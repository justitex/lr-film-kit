// AI 局部遮罩 (D-108)：Apple Vision 在本機偵測人物或主體。
// 用法：vision-subject-mask <影像> <person|subject> <最長邊> <輸出.rgb> <輸出.gray>
// 影像先縮到最長邊以內；寫出縮圖的 RGB8 與同尺寸的遮罩（8 位元灰階，無檔頭），
// stdout 印出 {"width","height","found"}。只讀輸入影像，不改原檔。
import CoreImage
import Foundation
import ImageIO
import Vision

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}

let args = CommandLine.arguments
guard args.count == 6, let maxEdge = Int(args[3]), maxEdge >= 64 else {
  fail("usage: vision-subject-mask <image> <person|subject> <maxEdge> <out.rgb> <out.gray>")
}
let kind = args[2]
guard kind == "person" || kind == "subject" else { fail("kind must be person or subject") }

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

let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
var mask: CIImage? = nil
do {
  if kind == "person" {
    let request = VNGeneratePersonSegmentationRequest()
    request.qualityLevel = .accurate
    request.outputPixelFormat = kCVPixelFormatType_OneComponent8
    try handler.perform([request])
    if let observation = request.results?.first { mask = CIImage(cvPixelBuffer: observation.pixelBuffer) }
  } else {
    let request = VNGenerateForegroundInstanceMaskRequest()
    try handler.perform([request])
    if let observation = request.results?.first, !observation.allInstances.isEmpty {
      let buffer = try observation.generateScaledMaskForImage(forInstances: observation.allInstances, from: handler)
      mask = CIImage(cvPixelBuffer: buffer)
    }
  }
} catch {
  fail("Vision failed: \(error.localizedDescription)")
}

var found = false
if let mask {
  let scaled = mask.transformed(by: CGAffineTransform(scaleX: CGFloat(width) / mask.extent.width,
                                                       y: CGFloat(height) / mask.extent.height))
  // Core Image's origin is bottom-left; rendering keeps rows top-down like the RGB above.
  writeRaw(scaled, format: .L8, bytesPerPixel: 1, to: args[5])
  found = true
} else {
  do { try Data(count: width * height).write(to: URL(fileURLWithPath: args[5])) } catch { fail("cannot write mask") }
}
print("{\"width\":\(width),\"height\":\(height),\"found\":\(found)}")
