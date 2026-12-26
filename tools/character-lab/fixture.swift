import AVFoundation
import Foundation
import CoreVideo

// Two seconds of empty frames, no cast and no private material.
let writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: CommandLine.arguments[1]), fileType: .mov)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 320, AVVideoHeightKey: 240])
let adapter = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input,
    sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                                  kCVPixelBufferWidthKey as String: 320, kCVPixelBufferHeightKey as String: 240])
writer.add(input)
precondition(writer.startWriting())
writer.startSession(atSourceTime: .zero)
let deadline = Date().addingTimeInterval(20)
for i in 0..<48 {
    while !input.isReadyForMoreMediaData {
        precondition(Date() < deadline)
        Thread.sleep(forTimeInterval: 0.005)
    }
    var px: CVPixelBuffer?
    precondition(CVPixelBufferPoolCreatePixelBuffer(nil, adapter.pixelBufferPool!, &px) == kCVReturnSuccess)
    CVPixelBufferLockBaseAddress(px!, [])
    memset(CVPixelBufferGetBaseAddress(px!)!, 255, CVPixelBufferGetBytesPerRow(px!)*240)
    CVPixelBufferUnlockBaseAddress(px!, [])
    precondition(adapter.append(px!, withPresentationTime: CMTime(value:Int64(i), timescale:24)))
}
writer.endSession(atSourceTime: CMTime(value:48, timescale:24))
input.markAsFinished()
let done = DispatchSemaphore(value:0)
writer.finishWriting { done.signal() }
precondition(done.wait(timeout:.now()+20) == .success && writer.status == .completed)
