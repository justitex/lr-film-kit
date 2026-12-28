// AI 局部遮罩 (D-108)：Apple Vision 在本機偵測人物或主體。
// 用法：vision-subject-mask <影像> <person|subject|none> <最長邊> <輸出.rgb> <輸出.gray> [點x 點y]
// 影像先縮到最長邊以內；寫出縮圖的 RGB8 與同尺寸的遮罩（8 位元灰階，無檔頭），
// stdout 印出 {"width","height","found","instances"}。有「點」（0–1，左上為原點）時只選
// 那一個人／物件 (D-110)。none 只輸出 RGB。只讀輸入影像，不改原檔。
// 臉部五官 (D-111)：種類寫成 face:skin,brows,eyes,sclera,iris,lips,teeth（任選），
// 依 Vision 臉部特徵點畫出各部位；有點時只選那張臉。
// 天空 (D-113)：種類 sky 寫出前景（人物＋主體）遮罩，stdout 多一個 labels（場景分類信心值）；
// 天空本身由 src/sky-mask.js 依規則找出。
import CoreImage
import Foundation
import ImageIO
import Vision

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}

let args = CommandLine.arguments
guard args.count == 6 || args.count == 8, let maxEdge = Int(args[3]), maxEdge >= 64 else {
  fail("usage: vision-subject-mask <image> <person|subject|sky|face:parts|none> <maxEdge> <out.rgb> <out.gray> [x y]")
}
let kind = args[2]
let facePartNames: Set<String> = ["skin", "brows", "eyes", "sclera", "iris", "lips", "teeth"]
var faceParts = Set<String>()
if kind.hasPrefix("face:") {
  faceParts = Set(kind.dropFirst(5).split(separator: ",").map(String.init))
  guard !faceParts.isEmpty, faceParts.isSubset(of: facePartNames) else { fail("unknown face part") }
}
guard kind == "person" || kind == "subject" || kind == "sky" || kind == "none" || !faceParts.isEmpty else {
  fail("kind must be person, subject, sky, face:<parts> or none")
}
var pick: CGPoint? = nil
if args.count == 8 {
  guard let x = Double(args[6]), let y = Double(args[7]), x >= 0, x <= 1, y >= 0, y <= 1 else { fail("pick must be 0–1") }
  pick = CGPoint(x: x, y: y)
}

guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil) else { fail("cannot read image") }
let options: [CFString: Any] = [
  kCGImageSourceCreateThumbnailFromImageAlways: true,
  kCGImageSourceCreateThumbnailWithTransform: true,
  kCGImageSourceThumbnailMaxPixelSize: maxEdge,
  kCGImageSourceShouldCacheImmediately: true,
]
guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { fail("cannot decode image") }
let width = image.width
let height = image.height
let context = CIContext(options: [.workingColorSpace: NSNull()])

func writeRaw(_ ci: CIImage, format: CIFormat, bytesPerPixel: Int, to path: String) {
  var data = Data(count: width * height * bytesPerPixel)
  data.withUnsafeMutableBytes { buffer in
    context.render(ci, toBitmap: buffer.baseAddress!, rowBytes: width * bytesPerPixel,
                   bounds: CGRect(x: 0, y: 0, width: width, height: height), format: format, colorSpace: nil)
  }
  do { try data.write(to: URL(fileURLWithPath: path)) } catch { fail("cannot write \(path)") }
}

// RGB8 of the downscaled image (guide for edge refinement and clarity).
var rgba = Data(count: width * height * 4)
rgba.withUnsafeMutableBytes { buffer in
  let space = CGColorSpace(name: CGColorSpace.sRGB)!
  let bitmap = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                         bytesPerRow: width * 4, space: space,
                         bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
  bitmap.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
}
var rgb = Data(count: width * height * 3)
rgba.withUnsafeBytes { (src: UnsafeRawBufferPointer) in
  rgb.withUnsafeMutableBytes { (dst: UnsafeMutableRawBufferPointer) in
    for i in 0..<(width * height) {
      dst[i * 3] = src[i * 4]; dst[i * 3 + 1] = src[i * 4 + 1]; dst[i * 3 + 2] = src[i * 4 + 2]
    }
  }
}
do { try rgb.write(to: URL(fileURLWithPath: args[4])) } catch { fail("cannot write rgb") }

// Label of the instance under the point (or the nearest one within 4 % of the
// short edge, so a tap just beside a thin arm still counts); 0 = none. With
// `threshold`, only values at least that high count (for a soft 0–255 mask).
func instanceAt(_ labels: CVPixelBuffer, _ point: CGPoint, threshold: Int = 1) -> Int {
  CVPixelBufferLockBaseAddress(labels, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(labels, .readOnly) }
  let w = CVPixelBufferGetWidth(labels), h = CVPixelBufferGetHeight(labels)
  let row = CVPixelBufferGetBytesPerRow(labels)
  guard let base = CVPixelBufferGetBaseAddress(labels)?.assumingMemoryBound(to: UInt8.self) else { return 0 }
  let px = min(w - 1, max(0, Int(point.x * Double(w)))), py = min(h - 1, max(0, Int(point.y * Double(h))))
  let radius = max(1, Int(Double(min(w, h)) * 0.04))
  var best = 0, bestDistance = Int.max
  for y in max(0, py - radius)...min(h - 1, py + radius) {
    for x in max(0, px - radius)...min(w - 1, px + radius) {
      let label = Int(base[y * row + x])
      let distance = (x - px) * (x - px) + (y - py) * (y - py)
      if label >= threshold && distance < bestDistance { best = label; bestDistance = distance }
    }
  }
  return bestDistance <= radius * radius ? best : 0
}


// ---- 臉部五官 (D-111) ----
// Landmark points come in image pixels with a bottom-left origin, the same as
// a CGBitmapContext's user space (whose memory rows run top-down), so a drawn
// mask lines up with the RGB written above.
func distance(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(a.x - b.x, a.y - b.y) }

func widest(_ points: [CGPoint]) -> CGFloat {
  var best: CGFloat = 0
  for i in 0..<points.count { for j in (i + 1)..<points.count { best = max(best, distance(points[i], points[j])) } }
  return best
}

func polygon(_ context: CGContext, _ points: [CGPoint]) {
  guard points.count >= 3 else { return }
  context.beginPath()
  context.addLines(between: points)
  context.closePath()
}

func grayContext() -> CGContext {
  let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)!
  context.setFillColor(gray: 0, alpha: 1)
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  context.setLineJoin(.round)
  context.setLineCap(.round)
  return context
}

struct FaceShape {
  var contour: [CGPoint]; var brows: [[CGPoint]]; var eyes: [[CGPoint]]; var pupils: [CGPoint?]
  var outerLips: [CGPoint]; var innerLips: [CGPoint]; var faceWidth: CGFloat
}

func faceShape(_ face: VNFaceObservation) -> FaceShape? {
  guard let marks = face.landmarks else { return nil }
  let size = CGSize(width: width, height: height)
  func points(_ region: VNFaceLandmarkRegion2D?) -> [CGPoint] { region?.pointsInImage(imageSize: size) ?? [] }
  let pupils = [marks.leftPupil, marks.rightPupil].map { points($0).first }
  return FaceShape(contour: points(marks.faceContour), brows: [points(marks.leftEyebrow), points(marks.rightEyebrow)],
                   eyes: [points(marks.leftEye), points(marks.rightEye)], pupils: pupils,
                   outerLips: points(marks.outerLips), innerLips: points(marks.innerLips),
                   faceWidth: face.boundingBox.width * CGFloat(width))
}

// Jaw outline (temple → chin → temple) closed by an arc over the forehead:
// about 0.45 of the brow-to-chin distance above the brows, below a typical hairline.
func skinOutline(_ shape: FaceShape) -> [CGPoint] {
  let contour = shape.contour
  let brows = shape.brows.flatMap { $0 }
  guard contour.count >= 5, !brows.isEmpty else { return contour }
  let a = contour.first!, b = contour.last!
  let chin = contour[contour.count / 2]
  let brow = CGPoint(x: brows.map(\.x).reduce(0, +) / CGFloat(brows.count), y: brows.map(\.y).reduce(0, +) / CGFloat(brows.count))
  let length = distance(brow, chin)
  guard length > 1 else { return contour }
  let up = CGPoint(x: (brow.x - chin.x) / length, y: (brow.y - chin.y) / length)
  let top = CGPoint(x: brow.x + up.x * length * 0.45, y: brow.y + up.y * length * 0.45)
  let centre = CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
  let half = CGPoint(x: (b.x - a.x) / 2, y: (b.y - a.y) / 2)
  let rise = max(0, (top.x - centre.x) * up.x + (top.y - centre.y) * up.y)
  var outline = contour
  for step in 1..<24 {
    let t = CGFloat(step) / 24 * .pi
    outline.append(CGPoint(x: centre.x + half.x * cos(t) + up.x * rise * sin(t), y: centre.y + half.y * cos(t) + up.y * rise * sin(t)))
  }
  return outline
}

func drawFaceParts(_ shapes: [FaceShape], _ parts: Set<String>) -> CGImage {
  let context = grayContext()
  for shape in shapes {
    let line = shape.faceWidth
    for (index, eye) in shape.eyes.enumerated() where eye.count >= 3 {
      let radius = widest(eye) * 0.21
      if parts.contains("eyes") || parts.contains("sclera") {
        context.setFillColor(gray: 1, alpha: 1); polygon(context, eye); context.fillPath()
      }
      if let pupil = shape.pupils[index], parts.contains("sclera") || parts.contains("iris") {
        context.saveGState()
        polygon(context, eye); context.clip()
        let keepIris = parts.contains("iris") || parts.contains("eyes")
        context.setFillColor(gray: keepIris ? 1 : 0, alpha: 1)
        context.fillEllipse(in: CGRect(x: pupil.x - radius, y: pupil.y - radius, width: radius * 2, height: radius * 2))
        context.restoreGState()
      }
    }
    if parts.contains("brows") {
      context.setFillColor(gray: 1, alpha: 1); context.setStrokeColor(gray: 1, alpha: 1)
      context.setLineWidth(max(1, line * 0.03))
      for brow in shape.brows where brow.count >= 2 {
        context.beginPath(); context.addLines(between: brow); context.strokePath()
        if brow.count >= 3 { polygon(context, brow); context.fillPath() }
      }
    }
    if parts.contains("lips"), shape.outerLips.count >= 3 {
      context.setFillColor(gray: 1, alpha: 1); polygon(context, shape.outerLips); context.fillPath()
      if !parts.contains("teeth") { context.setFillColor(gray: 0, alpha: 1); polygon(context, shape.innerLips); context.fillPath() }
    }
    if parts.contains("teeth"), shape.innerLips.count >= 3 {
      context.setFillColor(gray: 1, alpha: 1); polygon(context, shape.innerLips); context.fillPath()
    }
  }
  return context.makeImage()!
}

func mean(_ points: [CGPoint]) -> CGPoint {
  CGPoint(x: points.map(\.x).reduce(0, +) / CGFloat(max(1, points.count)), y: points.map(\.y).reduce(0, +) / CGFloat(max(1, points.count)))
}

func smoothstep(_ a: Double, _ b: Double, _ x: Double) -> Double {
  let t = min(1, max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t)
}

// Bangs, glasses or a hand over the face are not skin: compare each pixel's
// colour with the cheeks (between eyes and mouth) and fade out what is far
// from it in chroma or much darker.
func keepSkinColour(_ context: CGContext, _ shapes: [FaceShape]) {
  guard let data = context.data?.assumingMemoryBound(to: UInt8.self) else { return }
  let row = context.bytesPerRow
  struct Band { var mouth: CGPoint; var axis: CGPoint; var length: CGFloat; var centre: CGPoint; var half: CGFloat }
  let bands: [Band] = shapes.compactMap { shape in
    let eyes = shape.eyes.flatMap { $0 }
    guard !eyes.isEmpty, shape.outerLips.count >= 3 else { return nil }
    let eye = mean(eyes), mouth = mean(shape.outerLips)
    let length = distance(eye, mouth)
    guard length > 2 else { return nil }
    return Band(mouth: mouth, axis: CGPoint(x: (eye.x - mouth.x) / length, y: (eye.y - mouth.y) / length), length: length,
                centre: CGPoint(x: (eye.x + mouth.x) / 2, y: (eye.y + mouth.y) / 2), half: shape.faceWidth * 0.38)
  }
  var cbs: [Double] = [], crs: [Double] = [], ys: [Double] = []
  rgb.withUnsafeBytes { (pixels: UnsafeRawBufferPointer) in
    for y in 0..<height {
      for x in 0..<width where data[y * row + x] > 128 {
        let point = CGPoint(x: CGFloat(x), y: CGFloat(height - 1 - y))
        let inBand = bands.contains { band in
          let along = ((point.x - band.mouth.x) * band.axis.x + (point.y - band.mouth.y) * band.axis.y) / band.length
          let across = abs((point.x - band.centre.x) * band.axis.y - (point.y - band.centre.y) * band.axis.x)
          return along > 0.1 && along < 0.8 && across < band.half
        }
        guard inBand else { continue }
        let i = (y * width + x) * 3
        let r = Double(pixels[i]), g = Double(pixels[i + 1]), b = Double(pixels[i + 2])
        ys.append(0.299 * r + 0.587 * g + 0.114 * b)
        cbs.append(-0.1687 * r - 0.3313 * g + 0.5 * b)
        crs.append(0.5 * r - 0.4187 * g - 0.0813 * b)
      }
    }
  }
  guard ys.count >= 50 else { return }
  func median(_ values: [Double]) -> Double { let sorted = values.sorted(); return sorted[sorted.count / 2] }
  let cb = median(cbs), cr = median(crs), luma = median(ys)
  let spread = median(zip(cbs, crs).map { hypot($0 - cb, $1 - cr) })
  let near = max(8, spread * 2.5), far = near * 2.5
  rgb.withUnsafeBytes { (pixels: UnsafeRawBufferPointer) in
    for y in 0..<height {
      for x in 0..<width where data[y * row + x] > 0 {
        let i = (y * width + x) * 3
        let r = Double(pixels[i]), g = Double(pixels[i + 1]), b = Double(pixels[i + 2])
        let chroma = hypot(-0.1687 * r - 0.3313 * g + 0.5 * b - cb, 0.5 * r - 0.4187 * g - 0.0813 * b - cr)
        let y0 = 0.299 * r + 0.587 * g + 0.114 * b
        let weight = (1 - smoothstep(near, far, chroma)) * smoothstep(luma * 0.2, luma * 0.45, y0)
        data[y * row + x] = UInt8(Double(data[y * row + x]) * weight)
      }
    }
  }
}

// Skin: the face outline minus eyes, brows and mouth (each a little grown).
func drawFaceSkin(_ shapes: [FaceShape]) -> CGImage {
  let context = grayContext()
  for shape in shapes {
    context.setFillColor(gray: 1, alpha: 1); polygon(context, skinOutline(shape)); context.fillPath()
  }
  for shape in shapes {
    let line = shape.faceWidth
    context.setFillColor(gray: 0, alpha: 1); context.setStrokeColor(gray: 0, alpha: 1)
    for eye in shape.eyes where eye.count >= 3 {
      context.setLineWidth(max(1, line * 0.025)); polygon(context, eye); context.drawPath(using: .fillStroke)
    }
    for brow in shape.brows where brow.count >= 2 {
      context.setLineWidth(max(1, line * 0.045)); context.beginPath(); context.addLines(between: brow); context.strokePath()
      if brow.count >= 3 { polygon(context, brow); context.fillPath() }
    }
    if shape.outerLips.count >= 3 {
      context.setLineWidth(max(1, line * 0.015)); polygon(context, shape.outerLips); context.drawPath(using: .fillStroke)
    }
  }
  context.flush()
  keepSkinColour(context, shapes)
  return context.makeImage()!
}

let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
var mask: CIImage? = nil
var instances = 0
// sky (D-113): the mask written is the foreground (people and subjects, never
// sky); the sky itself is found by rules in src/sky-mask.js. Scene labels say
// whether this is an outdoor photo at all.
let skySceneLabels: Set<String> = [
  "outdoor", "foliage", "tree", "sky", "blue_sky", "cloudy", "sunset_sunrise", "rainbow",
  "window", "curtain", "interior_room", "bedroom", "housewares", "interior_shop", "kitchen", "bathroom",
]
var sceneLabels: [String: Double] = [:]
func scaledToImage(_ ci: CIImage) -> CIImage {
  ci.transformed(by: CGAffineTransform(scaleX: CGFloat(width) / ci.extent.width, y: CGFloat(height) / ci.extent.height))
}
do {
  if kind == "person" {
    let request = VNGeneratePersonSegmentationRequest()
    request.qualityLevel = .accurate
    request.outputPixelFormat = kCVPixelFormatType_OneComponent8
    let people = VNGeneratePersonInstanceMaskRequest()
    try handler.perform(pick == nil ? [request] : [request, people])
    if let observation = request.results?.first { mask = CIImage(cvPixelBuffer: observation.pixelBuffer) }
    if let pick, let fine = mask {
      // One person: the accurate outline, kept only where that person's
      // (coarser) instance mask is, slightly grown so hair is not clipped.
      // The instance masks spill far into the background, so the tap must be
      // on (or right beside) a person in the accurate outline.
      mask = nil
      let separate = people.results?.first
      instances = separate?.allInstances.count ?? 0
      let onPerson = request.results?.first.map { instanceAt($0.pixelBuffer, pick, threshold: 128) != 0 } ?? false
      if onPerson, let separate {
        let label = instanceAt(separate.instanceMask, pick)
        if label != 0 {
          let one = try separate.generateScaledMaskForImage(forInstances: IndexSet(integer: label), from: handler)
          // The instance mask is soft: harden it (0.3–0.7 → 0–1) so other people leave no ghost.
          let grown = scaledToImage(CIImage(cvPixelBuffer: one))
            .applyingFilter("CIColorMatrix", parameters: [
              "inputRVector": CIVector(x: 2.5, y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 0, y: 2.5, z: 0, w: 0),
              "inputBVector": CIVector(x: 0, y: 0, z: 2.5, w: 0), "inputBiasVector": CIVector(x: -0.75, y: -0.75, z: -0.75, w: 0),
            ])
            .applyingFilter("CIColorClamp")
            .applyingFilter("CIMorphologyMaximum", parameters: [kCIInputRadiusKey: Double(min(width, height)) * 0.012])
          // Blend with a mask rather than multiply: Vision's one-channel buffers do not carry a usable alpha.
          let black = CIImage(color: .black).cropped(to: CGRect(x: 0, y: 0, width: width, height: height))
          mask = scaledToImage(fine).applyingFilter("CIBlendWithMask", parameters: [
            kCIInputBackgroundImageKey: black, kCIInputMaskImageKey: grown,
          ])
        }
      }
    }
  } else if !faceParts.isEmpty {
    let marks = VNDetectFaceLandmarksRequest()
    let people = VNGeneratePersonSegmentationRequest()
    people.qualityLevel = .accurate
    people.outputPixelFormat = kCVPixelFormatType_OneComponent8
    try handler.perform(faceParts.contains("skin") ? [marks, people] : [marks])
    var faces = (marks.results ?? []).filter { $0.landmarks != nil }
    instances = faces.count
    if let pick {
      // Vision boxes are normalised with a bottom-left origin.
      let point = CGPoint(x: pick.x, y: 1 - pick.y)
      func centre(_ box: CGRect) -> CGPoint { CGPoint(x: box.midX, y: box.midY) }
      faces = faces
        .filter { $0.boundingBox.insetBy(dx: -$0.boundingBox.width * 0.25, dy: -$0.boundingBox.height * 0.25).contains(point) }
        .sorted { distance(centre($0.boundingBox), point) < distance(centre($1.boundingBox), point) }
      faces = Array(faces.prefix(1))
    }
    let shapes = faces.prefix(12).compactMap(faceShape)
    if !shapes.isEmpty {
      let others = faceParts.subtracting(["skin"])
      var combined: CIImage? = others.isEmpty ? nil : CIImage(cgImage: drawFaceParts(shapes, others))
      if faceParts.contains("skin") {
        var skin = CIImage(cgImage: drawFaceSkin(shapes))
        if let person = people.results?.first {
          // Keep the forehead arc off the background (grown a little so cheeks are not clipped).
          let grown = scaledToImage(CIImage(cvPixelBuffer: person.pixelBuffer))
            .applyingFilter("CIMorphologyMaximum", parameters: [kCIInputRadiusKey: Double(min(width, height)) * 0.004])
          let black = CIImage(color: .black).cropped(to: CGRect(x: 0, y: 0, width: width, height: height))
          skin = skin.applyingFilter("CIBlendWithMask", parameters: [kCIInputBackgroundImageKey: black, kCIInputMaskImageKey: grown])
        }
        combined = combined.map { skin.applyingFilter("CIMaximumCompositing", parameters: [kCIInputBackgroundImageKey: $0]) } ?? skin
      }
      // A slight blur so polygon edges are not jagged; the mask feather does the rest.
      let soft = max(0.6, Double(shapes.map(\.faceWidth).max() ?? 100) * 0.004)
      mask = combined!.clampedToExtent().applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: soft])
        .cropped(to: CGRect(x: 0, y: 0, width: width, height: height))
    }
  } else if kind == "sky" {
    let people = VNGeneratePersonSegmentationRequest()
    people.qualityLevel = .balanced
    people.outputPixelFormat = kCVPixelFormatType_OneComponent8
    let things = VNGenerateForegroundInstanceMaskRequest()
    let scene = VNClassifyImageRequest()
    try handler.perform([people, things, scene])
    for observation in scene.results ?? [] where skySceneLabels.contains(observation.identifier) && observation.confidence > 0.01 {
      sceneLabels[observation.identifier] = Double(observation.confidence)
    }
    var foreground: CIImage? = people.results?.first.map { scaledToImage(CIImage(cvPixelBuffer: $0.pixelBuffer)) }
    if let observation = things.results?.first, !observation.allInstances.isEmpty {
      let buffer = try observation.generateScaledMaskForImage(forInstances: observation.allInstances, from: handler)
      let subject = scaledToImage(CIImage(cvPixelBuffer: buffer))
      foreground = foreground.map { subject.applyingFilter("CIMaximumCompositing", parameters: [kCIInputBackgroundImageKey: $0]) } ?? subject
    }
    mask = foreground
  } else if kind == "subject" {
    let request = VNGenerateForegroundInstanceMaskRequest()
    try handler.perform([request])
    if let observation = request.results?.first, !observation.allInstances.isEmpty {
      instances = observation.allInstances.count
      var chosen = observation.allInstances
      if let pick {
        let label = instanceAt(observation.instanceMask, pick)
        chosen = label == 0 ? IndexSet() : IndexSet(integer: label)
      }
      if !chosen.isEmpty {
        let buffer = try observation.generateScaledMaskForImage(forInstances: chosen, from: handler)
        mask = CIImage(cvPixelBuffer: buffer)
      }
    }
  }
} catch {
  fail("Vision failed: \(error.localizedDescription)")
}

var found = false
if let mask {
  let scaled = (mask.extent.width == CGFloat(width) && mask.extent.height == CGFloat(height)) ? mask : scaledToImage(mask)
  // Core Image's origin is bottom-left; rendering keeps rows top-down like the RGB above.
  writeRaw(scaled, format: .L8, bytesPerPixel: 1, to: args[5])
  found = true
} else {
  do { try Data(count: width * height).write(to: URL(fileURLWithPath: args[5])) } catch { fail("cannot write mask") }
}
let labelsJson = sceneLabels.isEmpty ? "" : ",\"labels\":" + String(data: try! JSONSerialization.data(withJSONObject: sceneLabels), encoding: .utf8)!
print("{\"width\":\(width),\"height\":\(height),\"found\":\(found),\"instances\":\(instances)\(labelsJson)}")
