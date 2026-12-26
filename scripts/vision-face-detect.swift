import CoreImage
import CoreGraphics
import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

struct Eye: Codable {
    // Pupil offset from the eye's centre, as a share of half the eye's
    // width/height (0 = centred, ±1 = at the corner/lid).
    let dx: Double
    let dy: Double
    // Eye height / width: low when the eye is closed.
    let open: Double
}

struct Face: Codable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let confidence: Float
    // Head pose in degrees (0 = facing the camera); absent when Vision
    // cannot tell.
    let yaw: Double?
    let pitch: Double?
    let roll: Double?
    let eyes: [Eye]?
    // Rough eye width in pixels where the eyes were measured (larger is
    // more reliable).
    var eyePixels: Double? = nil
}

// Measured along the line between the eye corners (the two contour points
// farthest apart), in pixels, so a tilted head reads the same as an upright
// one. Vision's normalized landmark points are relative to the face box and
// stretched differently in x and y, so pixel positions are used instead.
func eye(_ contour: VNFaceLandmarkRegion2D?, _ pupil: VNFaceLandmarkRegion2D?, _ size: CGSize) -> Eye? {
    guard let contour = contour, contour.pointCount >= 4,
          let pupil = pupil, pupil.pointCount >= 1 else { return nil }
    let points = contour.pointsInImage(imageSize: size)
    var cornerA = points[0]
    var cornerB = points[0]
    var widest = 0.0
    for i in 0..<points.count {
        for j in (i + 1)..<points.count {
            let distance = hypot(Double(points[j].x - points[i].x), Double(points[j].y - points[i].y))
            if distance > widest { widest = distance; cornerA = points[i]; cornerB = points[j] }
        }
    }
    guard widest > 1 else { return nil }
    if cornerA.x > cornerB.x { swap(&cornerA, &cornerB) }
    let ux = Double(cornerB.x - cornerA.x) / widest
    let uy = Double(cornerB.y - cornerA.y) / widest
    // Perpendicular, pointing up in Vision's bottom-left image space.
    let vx = -uy
    let vy = ux
    let across = points.map { Double($0.x) * vx + Double($0.y) * vy }
    guard let low = across.min(), let high = across.max(), high - low > 0.0001 else { return nil }
    let centreAlong = (Double(cornerA.x + cornerB.x) * ux + Double(cornerA.y + cornerB.y) * uy) / 2
    let centreAcross = (low + high) / 2
    let p = pupil.pointsInImage(imageSize: size)[0]
    let along = Double(p.x) * ux + Double(p.y) * uy
    let up = Double(p.x) * vx + Double(p.y) * vy
    return Eye(
        dx: (along - centreAlong) / (widest / 2),
        // Positive means looking down.
        dy: -(up - centreAcross) / ((high - low) / 2),
        open: (high - low) / widest
    )
}

func degrees(_ value: NSNumber?) -> Double? {
    guard let value = value else { return nil }
    return value.doubleValue * 180.0 / Double.pi
}

struct Joint: Codable {
    let x: Double
    let y: Double
    let confidence: Float
}

struct Body: Codable {
    let joints: [String: Joint]
}

struct Result: Codable {
    let width: Int
    let height: Int
    let faces: [Face]
    let bodies: [Body]
    let hasPersonMask: Bool
}

// usage: vision-face-detect IMAGE [PERSON_MASK_PNG] [--eyes LARGER_IMAGE]
// --eyes: the same picture at a higher resolution (same framing and
// orientation); each face found in IMAGE is cropped from it and measured
// again there for head pose and eyes.
var positional: [String] = []
var eyesImagePath: String? = nil
var argumentIndex = 1
while argumentIndex < CommandLine.arguments.count {
    let argument = CommandLine.arguments[argumentIndex]
    if argument == "--eyes", argumentIndex + 1 < CommandLine.arguments.count {
        eyesImagePath = CommandLine.arguments[argumentIndex + 1]
        argumentIndex += 2
    } else {
        positional.append(argument)
        argumentIndex += 1
    }
}
guard positional.count == 1 || positional.count == 2 else {
    FileHandle.standardError.write(Data("usage: vision-face-detect IMAGE [PERSON_MASK_PNG] [--eyes LARGER_IMAGE]\n".utf8))
    exit(64)
}

let personMaskURL = positional.count == 2
    ? URL(fileURLWithPath: positional[1])
    : nil

func loadImage(_ path: String) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(source, 0, nil)
}

let url = URL(fileURLWithPath: positional[0]) as CFURL
guard let source = CGImageSourceCreateWithURL(url, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    FileHandle.standardError.write(Data("unable to decode image\n".utf8))
    exit(65)
}

// Crops one face (top-left normalized box) from the larger image with room
// around it, finds the face there again and returns it with pose and eyes
// measured at that resolution; nil keeps the original measurement.
func refine(_ face: Face, in large: CGImage) -> Face? {
    let side = max(face.width * Double(large.width), face.height * Double(large.height)) * 1.8
    let centreX = (face.x + face.width / 2) * Double(large.width)
    let centreY = (face.y + face.height / 2) * Double(large.height)
    let rect = CGRect(x: centreX - side / 2, y: centreY - side / 2, width: side, height: side)
        .intersection(CGRect(x: 0, y: 0, width: large.width, height: large.height)).integral
    guard rect.width >= 48, rect.height >= 48, let crop = large.cropping(to: rect) else { return nil }
    let rectangles = VNDetectFaceRectanglesRequest()
    rectangles.revision = VNDetectFaceRectanglesRequestRevision3
    let handler = VNImageRequestHandler(cgImage: crop, orientation: .up, options: [:])
    guard (try? handler.perform([rectangles])) != nil,
          let found = rectangles.results, !found.isEmpty else { return nil }
    // The face nearest the middle of the crop is the one we cut around.
    let match = found.min { a, b in
        hypot(a.boundingBox.midX - 0.5, a.boundingBox.midY - 0.5) < hypot(b.boundingBox.midX - 0.5, b.boundingBox.midY - 0.5)
    }!
    let landmarks = VNDetectFaceLandmarksRequest()
    landmarks.inputFaceObservations = [match]
    guard (try? handler.perform([landmarks])) != nil,
          let marked = landmarks.results?.first?.landmarks else { return nil }
    let size = CGSize(width: crop.width, height: crop.height)
    let eyes = [
        eye(marked.leftEye, marked.leftPupil, size),
        eye(marked.rightEye, marked.rightPupil, size),
    ].compactMap { $0 }
    return Face(
        x: face.x, y: face.y, width: face.width, height: face.height, confidence: face.confidence,
        yaw: degrees(match.yaw) ?? face.yaw, pitch: degrees(match.pitch) ?? face.pitch,
        roll: degrees(match.roll) ?? face.roll,
        eyes: eyes.isEmpty ? face.eyes : eyes, eyePixels: Double(crop.width) / 1.8 * 0.25
    )
}

// Revision 3 gives continuous head pose (the landmarks request only reports
// coarse 45° steps); landmarks then add eye and pupil points per face.
let faceRequest = VNDetectFaceRectanglesRequest()
faceRequest.revision = VNDetectFaceRectanglesRequestRevision3
faceRequest.usesCPUOnly = true
let bodyRequest = VNDetectHumanBodyPoseRequest()
bodyRequest.usesCPUOnly = true
let personRequest = VNGeneratePersonSegmentationRequest()
personRequest.qualityLevel = .balanced
personRequest.outputPixelFormat = kCVPixelFormatType_OneComponent8
let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])

do {
    try handler.perform([faceRequest, bodyRequest])
    let found = faceRequest.results ?? []
    var landmarksByIndex: [Int: VNFaceLandmarks2D] = [:]
    if !found.isEmpty {
        let landmarkRequest = VNDetectFaceLandmarksRequest()
        landmarkRequest.inputFaceObservations = found
        landmarkRequest.usesCPUOnly = true
        do {
            try handler.perform([landmarkRequest])
            for (index, observation) in (landmarkRequest.results ?? []).enumerated() where index < found.count {
                if let landmarks = observation.landmarks { landmarksByIndex[index] = landmarks }
            }
        } catch {
            FileHandle.standardError.write(Data("Vision landmarks unavailable: \(error)\n".utf8))
        }
    }
    let faces = found.enumerated().map { (index, observation) -> Face in
        let box = observation.boundingBox
        // Vision uses a bottom-left origin; browser and ffmpeg coordinates use
        // top-left. Keep values normalized so preview/output sizes can differ.
        let landmarks = landmarksByIndex[index]
        let imageSize = CGSize(width: image.width, height: image.height)
        let eyes = [
            eye(landmarks?.leftEye, landmarks?.leftPupil, imageSize),
            eye(landmarks?.rightEye, landmarks?.rightPupil, imageSize),
        ].compactMap { $0 }
        return Face(
            x: box.origin.x,
            y: 1.0 - box.origin.y - box.height,
            width: box.width,
            height: box.height,
            confidence: observation.confidence,
            yaw: degrees(observation.yaw),
            pitch: degrees(observation.pitch),
            roll: degrees(observation.roll),
            eyes: eyes.isEmpty ? nil : eyes,
            eyePixels: box.width * Double(image.width) * 0.25
        )
    }
    var measuredFaces = faces
    if let path = eyesImagePath, let large = loadImage(path) {
        measuredFaces = faces.map { face in refine(face, in: large) ?? face }
    }
    let jointNames: [(String, VNHumanBodyPoseObservation.JointName)] = [
        ("nose", .nose), ("neck", .neck), ("root", .root),
        ("leftShoulder", .leftShoulder), ("rightShoulder", .rightShoulder),
        ("leftElbow", .leftElbow), ("rightElbow", .rightElbow),
        ("leftWrist", .leftWrist), ("rightWrist", .rightWrist),
        ("leftHip", .leftHip), ("rightHip", .rightHip),
        ("leftKnee", .leftKnee), ("rightKnee", .rightKnee),
        ("leftAnkle", .leftAnkle), ("rightAnkle", .rightAnkle)
    ]
    let bodies = try (bodyRequest.results ?? []).map { observation -> Body in
        let recognized = try observation.recognizedPoints(.all)
        var joints: [String: Joint] = [:]
        for (label, name) in jointNames {
            guard let point = recognized[name], point.confidence >= 0.15 else { continue }
            joints[label] = Joint(
                x: point.location.x,
                y: 1.0 - point.location.y,
                confidence: point.confidence
            )
        }
        return Body(joints: joints)
    }
    var hasPersonMask = false
    if let maskURL = personMaskURL {
        do {
            try handler.perform([personRequest])
            if let pixelBuffer = personRequest.results?.first?.pixelBuffer {
                let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
                let context = CIContext(options: [.useSoftwareRenderer: false])
                guard let mask = context.createCGImage(ciImage, from: ciImage.extent),
                      let destination = CGImageDestinationCreateWithURL(
                        maskURL as CFURL, UTType.png.identifier as CFString, 1, nil
                      ) else {
                    throw NSError(
                        domain: "LRFilmVision", code: 1,
                        userInfo: [NSLocalizedDescriptionKey: "unable to create person mask"]
                    )
                }
                CGImageDestinationAddImage(destination, mask, nil)
                guard CGImageDestinationFinalize(destination) else {
                    throw NSError(
                        domain: "LRFilmVision", code: 2,
                        userInfo: [NSLocalizedDescriptionKey: "unable to save person mask"]
                    )
                }
                hasPersonMask = true
            }
        } catch {
            try? FileManager.default.removeItem(at: maskURL)
            FileHandle.standardError.write(Data("Vision person segmentation unavailable: \(error)\n".utf8))
        }
    }
    let data = try JSONEncoder().encode(Result(
        width: image.width, height: image.height, faces: measuredFaces, bodies: bodies,
        hasPersonMask: hasPersonMask
    ))
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
} catch {
    FileHandle.standardError.write(Data("Vision face detection failed: \(error)\n".utf8))
    exit(70)
}
