// AI 局部遮罩 (D-108)：Apple Vision 在本機偵測人物或主體。
// 用法：vision-subject-mask <影像> <person|subject|none> <最長邊> <輸出.rgb> <輸出.gray> [點x 點y]
// 影像先縮到最長邊以內；寫出縮圖的 RGB8 與同尺寸的遮罩（8 位元灰階，無檔頭），
// stdout 印出 {"width","height","found","instances"}。有「點」（0–1，左上為原點）時只選
// 那一個人／物件 (D-110)。none 只輸出 RGB。只讀輸入影像，不改原檔。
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
  fail("usage: vision-subject-mask <image> <person|subject|none> <maxEdge> <out.rgb> <out.gray> [x y]")
}
let kind = args[2]
guard kind == "person" || kind == "subject" || kind == "none" else { fail("kind must be person, subject or none") }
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

let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
var mask: CIImage? = nil
var instances = 0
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
print("{\"width\":\(width),\"height\":\(height),\"found\":\(found),\"instances\":\(instances)}")
