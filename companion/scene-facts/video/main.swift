// SPDX-License-Identifier: GPL-3.0-or-later
// Turns a few compressed HEVC pictures into one small JPEG of the last of them,
// on this Mac, with Apple's own decoder. The pictures come in on stdin in the
// form that video.js describes, the JPEG goes out on stdout, and the process
// ends. It takes one of two fixed words and nothing else: no path, address,
// title or setting. Before it reads a byte it gives up the network, all writing
// to disk and everything in the folders of users. Apple may do the decoding in
// a process of its own, which macOS confines. It logs nothing, and no failure
// is explained.
//   still     the last picture, small, with its time
//   check     whether this program is shut in as it should be
import CoreGraphics
import CoreMedia
import CoreVideo
import Darwin
import Foundation
import ImageIO
import VideoToolbox

@_silgen_name("sandbox_init")
func sandboxInit(_ profile: UnsafePointer<CChar>, _ flags: UInt64, _ error: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) -> Int32

// The same bounds as in video.js.
let maxBytes = 8 * 1024 * 1024 + 64 * 1024, maxUnits = 360, maxSets = 10, maxStamp: UInt32 = 10_000_000, maxJpeg = 70 * 1024, seconds: UInt32 = 6
let maxWidth = 4096, maxHeight = 2304, outWidth = 320.0, outHeight = 180.0

func quit(_ code: Int32 = 1) -> Never { _exit(code) }

func confine() {
  var none = rlimit(rlim_cur: 0, rlim_max: 0)
  if setrlimit(RLIMIT_CORE, &none) != 0 { quit() } // no picture in a crash file
  var error: UnsafeMutablePointer<CChar>?
  let profile = "(version 1)(allow default)(deny network*)(deny file-write*)(deny process-exec*)(deny process-fork)(deny file-read* (subpath \"/Users\") (subpath \"/Volumes\"))"
  if sandboxInit(profile, 0, &error) != 0 { quit(3) }
  alarm(seconds) // ends the process whatever it is doing
}

// Tries what confine() has just forbidden. All of it has to be refused.
func confined() -> Bool {
  let name = "/private/tmp/velvo-video-check-\(getpid())", file = open(name, O_CREAT | O_EXCL | O_WRONLY, 0o600)
  if file >= 0 { close(file); unlink(name); return false }
  if errno != EPERM || opendir("/Users") != nil || errno != EPERM { return false }
  var address = sockaddr_in(), child: pid_t = 0
  address.sin_family = sa_family_t(AF_INET); address.sin_port = in_port_t(9).bigEndian; address.sin_addr.s_addr = in_addr_t(0x7f000001).bigEndian
  let made = socket(AF_INET, SOCK_STREAM, 0)
  if made >= 0 {
    let joined = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(made, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
    if joined == 0 || errno != EPERM { return false }
  }
  return posix_spawn(&child, "/usr/bin/true", nil, nil, [nil], nil) != 0
}

func readInput() -> [UInt8] {
  var data = [UInt8](), chunk = [UInt8](repeating: 0, count: 1 << 18)
  while true {
    let count = read(0, &chunk, chunk.count)
    if count < 0 { quit() }
    if count == 0 { return data }
    data.append(contentsOf: chunk[0..<count])
    if data.count > maxBytes { quit() }
  }
}

func send(_ data: Data) {
  data.withUnsafeBytes { bytes in
    var at = 0
    while at < bytes.count {
      let count = write(1, bytes.baseAddress! + at, bytes.count - at)
      if count <= 0 { quit() }
      at += count
    }
  }
}

struct Job { var width = 0, height = 0, sets: [Range<Int>] = [], units: [(place: Range<Int>, stamp: UInt32)] = [] }

// The tables, or nil unless they fit the bytes exactly.
func parse(_ bytes: [UInt8]) -> Job? {
  func number(_ at: Int, _ size: Int) -> Int { return bytes[at..<at + size].reduce(0) { $0 << 8 | Int($1) } }
  guard bytes.count > 12, Array(bytes[0..<4]) == Array("VHV1".utf8) else { return nil }
  var job = Job()
  job.width = number(4, 2); job.height = number(6, 2)
  let sets = number(8, 2), units = number(10, 2), tables = 12 + sets * 2 + units * 8
  guard (16...maxWidth).contains(job.width), (16...maxHeight).contains(job.height), (3...maxSets).contains(sets), (1...maxUnits).contains(units), bytes.count > tables else { return nil }
  var at = tables
  for i in 0..<sets {
    let size = number(12 + i * 2, 2)
    guard size > 2, size <= bytes.count - at else { return nil }
    job.sets.append(at..<at + size); at += size
  }
  for i in 0..<units {
    let entry = 12 + sets * 2 + i * 8, size = number(entry, 4), stamp = UInt32(number(entry + 4, 4)), from = at
    guard size > 6, size <= bytes.count - at, i == 0 ? stamp == 0 : stamp > 0 && stamp <= maxStamp else { return nil }
    // Whole slices of one picture and nothing else, the first one a place to
    // start and all others shown after it.
    while at < from + size {
      guard from + size - at > 6 else { return nil }
      let length = number(at, 4), kind = Int(bytes[at + 4] >> 1)
      guard length > 2, length <= from + size - at - 4, i == 0 ? (16...21).contains(kind) : kind <= 5 else { return nil }
      at += 4 + length
    }
    job.units.append((from..<at, stamp))
  }
  return at == bytes.count && Set(job.units.map { $0.stamp }).count == units ? job : nil
}

func describe(_ bytes: [UInt8], _ job: Job) -> CMVideoFormatDescription? {
  var made: CMFormatDescription?
  bytes.withUnsafeBufferPointer { all in
    let places = job.sets.map { all.baseAddress! + $0.lowerBound }, sizes = job.sets.map { $0.count }
    if CMVideoFormatDescriptionCreateFromHEVCParameterSets(allocator: nil, parameterSetCount: places.count, parameterSetPointers: places, parameterSetSizes: sizes,
      nalUnitHeaderLength: 4, extensions: nil, formatDescriptionOut: &made) != noErr { made = nil }
  }
  guard let format = made else { return nil }
  let size = CMVideoFormatDescriptionGetDimensions(format), shown = CMVideoFormatDescriptionGetPresentationDimensions(format, usePixelAspectRatio: true, useCleanAperture: true)
  return Int(size.width) == job.width && Int(size.height) == job.height && Int(shown.width.rounded()) == job.width && Int(shown.height.rounded()) == job.height ? format : nil
}

// Decodes one after the other. Every picture has to come out, once, whole, in
// its turn and with its own time. Returns the last one.
func decode(_ bytes: [UInt8], _ job: Job) -> CVPixelBuffer? {
  guard let format = describe(bytes, job) else { return nil }
  var made: VTDecompressionSession?
  guard VTDecompressionSessionCreate(allocator: nil, formatDescription: format, decoderSpecification: nil, imageBufferAttributes: nil, outputCallback: nil, decompressionSessionOut: &made) == noErr,
    let session = made else { return nil }
  defer { VTDecompressionSessionInvalidate(session) }
  var kept: CVPixelBuffer?, seen = 0, good = true
  let lock = NSLock()
  for (i, unit) in job.units.enumerated() {
    var block: CMBlockBuffer?, sample: CMSampleBuffer?, size = unit.place.count
    var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMTime(value: Int64(unit.stamp), timescale: 1_000_000), decodeTimeStamp: .invalid)
    guard CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: size, blockAllocator: nil, customBlockSource: nil, offsetToData: 0, dataLength: size,
      flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block) == noErr, let data = block,
      bytes.withUnsafeBufferPointer({ CMBlockBufferReplaceDataBytes(with: $0.baseAddress! + unit.place.lowerBound, blockBuffer: data, offsetIntoDestination: 0, dataLength: size) }) == noErr,
      CMSampleBufferCreateReady(allocator: nil, dataBuffer: data, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 1, sampleTimingArray: &timing,
        sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample) == noErr, let one = sample else { return nil }
    let status = VTDecompressionSessionDecodeFrame(session, sampleBuffer: one, flags: [], infoFlagsOut: nil) { status, flags, image, time, _ in
      lock.lock()
      if status != noErr || flags.contains(.frameDropped) || image == nil || seen != i || time != timing.presentationTimeStamp ||
        CVPixelBufferGetWidth(image!) != job.width || CVPixelBufferGetHeight(image!) != job.height { good = false }
      seen += 1
      kept = image
      lock.unlock()
    }
    if status != noErr { return nil }
  }
  if VTDecompressionSessionWaitForAsynchronousFrames(session) != noErr { return nil }
  lock.lock(); defer { lock.unlock() }
  return good && seen == job.units.count ? kept : nil
}

// The picture at its small size, in the colours of an ordinary screen.
func small(_ picture: CVPixelBuffer, _ job: Job) -> CGImage? {
  let scale = min(1, outWidth / Double(job.width), outHeight / Double(job.height))
  let width = max(1, Int((Double(job.width) * scale).rounded())), height = max(1, Int((Double(job.height) * scale).rounded()))
  var made: CVPixelBuffer?, transfer: VTPixelTransferSession?
  guard CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &made) == kCVReturnSuccess, let target = made,
    VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer) == noErr, let session = transfer else { return nil }
  defer { VTPixelTransferSessionInvalidate(session) }
  for (key, value) in [(kVTPixelTransferPropertyKey_ScalingMode, kVTScalingMode_Normal), (kVTPixelTransferPropertyKey_DownsamplingMode, kVTDownsamplingMode_Average),
    (kVTPixelTransferPropertyKey_DestinationColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2), (kVTPixelTransferPropertyKey_DestinationTransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2)] {
    if VTSessionSetProperty(session, key: key, value: value) != noErr { return nil }
  }
  guard VTPixelTransferSessionTransferImage(session, from: picture, to: target) == noErr, CVPixelBufferLockBaseAddress(target, .readOnly) == kCVReturnSuccess else { return nil }
  defer { CVPixelBufferUnlockBaseAddress(target, .readOnly) }
  guard let space = CGColorSpace(name: CGColorSpace.sRGB), let context = CGContext(data: CVPixelBufferGetBaseAddress(target), width: width, height: height, bitsPerComponent: 8,
    bytesPerRow: CVPixelBufferGetBytesPerRow(target), space: space, bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
  return context.makeImage()
}

// A JPEG without the parts that can hold metadata.
func jpeg(_ image: CGImage) -> Data? {
  let made = NSMutableData()
  guard let target = CGImageDestinationCreateWithData(made, "public.jpeg" as CFString, 1, nil) else { return nil }
  CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
  guard CGImageDestinationFinalize(target) else { return nil }
  let bytes = [UInt8](made as Data)
  var out = Data([0xff, 0xd8]), at = 2
  while at + 4 <= bytes.count, bytes[at] == 0xff {
    let marker = bytes[at + 1], end = at + 2 + (Int(bytes[at + 2]) << 8 | Int(bytes[at + 3]))
    guard end <= bytes.count else { return nil }
    if marker == 0xda { out.append(contentsOf: bytes[at...]); return out.count <= maxJpeg ? out : nil }
    if !(0xe0...0xef).contains(marker) && marker != 0xfe { out.append(contentsOf: bytes[at..<end]) }
    at = end
  }
  return nil
}

guard CommandLine.arguments.count == 2 else { quit(2) }
let task = CommandLine.arguments[1]
guard ["still", "check"].contains(task) else { quit(2) }
confine()
if task == "check" {
  guard confined() else { quit() }
  send(Data("ok\n".utf8))
  quit(0)
}
let input = readInput()
guard let job = parse(input), let picture = decode(input, job), let image = small(picture, job), let made = jpeg(image) else { quit() }
let stamp = job.units.last!.stamp
send(Data([UInt8(image.width >> 8), UInt8(image.width & 255), UInt8(image.height >> 8), UInt8(image.height & 255),
  UInt8(stamp >> 24), UInt8(stamp >> 16 & 255), UInt8(stamp >> 8 & 255), UInt8(stamp & 255)]) + made)
quit(0)
