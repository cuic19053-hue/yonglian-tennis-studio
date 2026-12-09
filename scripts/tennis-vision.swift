import Foundation
import ImageIO
import Vision

struct Joint: Encodable {
    let name: String
    let x, y: CGFloat
    let confidence: Float
}

struct Person: Encodable {
    let joints: [Joint]
}

func readImage() -> CGImage {
    let limit = 8 * 1024 * 1024
    let data = FileHandle.standardInput.readData(ofLength: limit + 1)
    guard data.count <= limit else { exit(66) }
    let types = ["image/png": "public.png", "image/jpeg": "public.jpeg"]
    guard CommandLine.arguments.count == 2, let type = types[CommandLine.arguments[1]],
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          CGImageSourceGetType(source) as String? == type,
          CGImageSourceGetStatus(source) == .statusComplete, CGImageSourceGetCount(source) == 1,
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int,
          let height = properties[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0 else { exit(65) }
    guard width <= 8192, height <= 8192, width * height <= 16_777_216 else { exit(66) }

    // Apply EXIF rotation/mirroring before Vision so points overlay the displayed photo.
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceThumbnailMaxPixelSize: 2048
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
          CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { exit(65) }
    return image
}

@available(macOS 11, *)
func detect(_ image: CGImage) throws -> [Person] {
    let names: [(VNHumanBodyPoseObservation.JointName, String)] = [
        (.nose, "nose"), (.neck, "neck"), (.root, "root"),
        (.leftEye, "leftEye"), (.rightEye, "rightEye"),
        (.leftEar, "leftEar"), (.rightEar, "rightEar"),
        (.leftShoulder, "leftShoulder"), (.rightShoulder, "rightShoulder"),
        (.leftElbow, "leftElbow"), (.rightElbow, "rightElbow"),
        (.leftWrist, "leftWrist"), (.rightWrist, "rightWrist"),
        (.leftHip, "leftHip"), (.rightHip, "rightHip"),
        (.leftKnee, "leftKnee"), (.rightKnee, "rightKnee"),
        (.leftAnkle, "leftAnkle"), (.rightAnkle, "rightAnkle")
    ]
    let request = VNDetectHumanBodyPoseRequest()
    try VNImageRequestHandler(cgImage: image, orientation: .up).perform([request])
    return try (request.results ?? []).compactMap { observation in
        let points = try observation.recognizedPoints(.all)
        let joints: [Joint] = names.compactMap { key, name in
            guard let point = points[key], point.confidence.isFinite, point.confidence > 0,
                  (0...1).contains(point.location.x), (0...1).contains(point.location.y)
            else { return nil }
            return Joint(name: name, x: point.location.x, y: 1 - point.location.y,
                         confidence: point.confidence)
        }
        return joints.isEmpty ? nil : Person(joints: joints)
    }
}

if #available(macOS 11, *) {
    do {
        let people = try detect(readImage())
        FileHandle.standardOutput.write(try JSONEncoder().encode(["people": people]))
    } catch {
        exit(69)
    }
} else {
    exit(69)
}
