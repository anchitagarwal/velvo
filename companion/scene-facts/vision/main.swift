// SPDX-License-Identifier: GPL-3.0-or-later
// Names a few things in one small picture with Apple's own classifier, on this
// Mac. One JPEG comes in on stdin, one short answer goes out on stdout, and the
// process ends. It takes one of three fixed words and nothing else: no path,
// address, title or setting. Before it reads a byte it gives up the network
// and all writing to disk. It logs nothing, and no failure is explained.
//   classify  {"v":1,"clues":["bridge"]}, at most three ids from the list below
//   still     the picture drawn anew without metadata, with a small preview, or
//             nothing for one that is black, white or flat
//   check     whether the classifier runs here at all, shut in as it should be
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import Vision

@_silgen_name("sandbox_init")
func sandboxInit(_ profile: UnsafePointer<CChar>, _ flags: UInt64, _ error: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) -> Int32

let maxBytes = 72 * 1024, minSide = 64, maxSide = 640, seconds: UInt32 = 6

// The words of the classifier that stand for a clue (contract.js). It has none
// for church, palace, station, hotel, school, market and ship. Near ones,
// such as "warship", would say something else.
let words = ["bridge": "bridge", "castle": "castle", "lighthouse": "lighthouse", "harbour": "harbor", "beach": "beach", "desert": "desert", "forest": "forest",
  "mountain": "mountain", "waterfall": "waterfall", "tower": "tower", "museum": "museum", "library": "library", "airport": "airport", "train": "train", "car": "car",
  "motorcycle": "motorcycle", "bicycle": "bicycle", "boat": "boat", "aircraft": "aircraft", "piano": "piano", "clock": "clock", "sword": "sword", "mask": "mask",
  "phone": "telephone", "statue": "statue"]
// Apple gives each word a curve from its own tests: how often the word was right
// at a given score. A word counts only where that was at least eight times in
// ten. Those tests were not films, so it stays a guess. More than three words at
// once is no answer.
let floor: Float = 0.3, right: Float = 0.8, most = 3
let points: [Float] = [0.01, 0.02, 0.05] + stride(from: Float(0.1), to: 0.96, by: 0.05)

func quit(_ code: Int32 = 1) -> Never { _exit(code) }

func confine() {
  var none = rlimit(rlim_cur: 0, rlim_max: 0)
  if setrlimit(RLIMIT_CORE, &none) != 0 { quit() } // no picture in a crash file
  var error: UnsafeMutablePointer<CChar>?
  if sandboxInit("(version 1)(allow default)(deny network*)(deny file-write*)(deny process-exec*)(deny process-fork)", 0, &error) != 0 { quit(3) }
  alarm(seconds) // ends the process whatever it is doing
}

// Tries what confine() has just forbidden: a file, a connection to this very
// Mac, and another program. All three have to be refused.
func confined() -> Bool {
  let name = "/private/tmp/velvo-vision-check-\(getpid())", file = open(name, O_CREAT | O_EXCL | O_WRONLY, 0o600)
  if file >= 0 { close(file); unlink(name); return false }
  if errno != EPERM { return false }
  var address = sockaddr_in(), child: pid_t = 0
  address.sin_family = sa_family_t(AF_INET); address.sin_port = in_port_t(9).bigEndian; address.sin_addr.s_addr = in_addr_t(0x7f000001).bigEndian
  let made = socket(AF_INET, SOCK_STREAM, 0)
  if made >= 0 {
    let joined = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(made, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
    if joined == 0 || errno != EPERM { return false }
  }
  return posix_spawn(&child, "/usr/bin/true", nil, nil, [nil], nil) != 0
}

func readInput() -> Data {
  var data = Data(), chunk = [UInt8](repeating: 0, count: 16384)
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

// A code table of the picture: for each length the first code, how many there
// are and where their symbols begin.
struct Codes {
  var first = [Int](repeating: 0, count: 17), count = [Int](repeating: 0, count: 17), start = [Int](repeating: 0, count: 17), symbols: [UInt8] = []
  init?(_ counts: ArraySlice<UInt8>, _ symbols: ArraySlice<UInt8>) {
    var code = 0, at = 0
    for (i, given) in counts.enumerated() {
      code <<= 1
      first[i + 1] = code; count[i + 1] = Int(given); start[i + 1] = at
      code += Int(given); at += Int(given)
      if code > 1 << (i + 1) { return nil }
    }
    if at == 0 || at != symbols.count { return nil }
    self.symbols = Array(symbols)
  }
}

// The bits of the picture data, up to the first marker.
struct Bits {
  let bytes: [UInt8]
  var at: Int, held = 0, left = 0
  mutating func bit() -> Int? {
    if left == 0 {
      guard at < bytes.count else { return nil }
      held = Int(bytes[at])
      if held == 0xff { guard at + 1 < bytes.count, bytes[at + 1] == 0 else { return nil }; at += 1 }
      at += 1; left = 8
    }
    left -= 1
    return held >> left & 1
  }
  mutating func skip(_ count: Int) -> Bool { for _ in 0..<count where bit() == nil { return false }; return true }
  mutating func symbol(_ codes: Codes) -> Int? {
    var code = 0
    for length in 1...16 {
      guard let next = bit() else { return nil }
      code = code << 1 | next
      let place = code - codes.first[length]
      if place < codes.count[length] { return place < 0 ? nil : Int(codes.symbols[codes.start[length] + place]) }
    }
    return nil
  }
  // One block of 64 values: read through to its end, and not kept.
  mutating func block(_ dc: Codes, _ ac: Codes) -> Bool {
    guard let size = symbol(dc), size <= 11, skip(size) else { return false }
    var at = 1
    while at < 64 {
      guard let next = symbol(ac) else { return false }
      let run = next >> 4, size = next & 15
      if next == 0 { return true }
      if size == 0 ? run != 15 : size > 10 { return false }
      at += run + 1
      if at > 64 || !skip(size) { return false }
    }
    return true
  }
}

// The size of a whole, ordinary JPEG, or nil: 8-bit baseline, gray or color in
// one scan, as a browser writes it. Decoders fill in what is missing without a
// word, so all of it is read through here first. Every block has to be there,
// and the end right behind the last one and at the end of the data. So one that
// was cut off, also with an end put back, or that has anything behind it, is
// refused.
func size(of data: Data) -> (Int, Int)? {
  let bytes = [UInt8](data), end = bytes.count - 2
  guard end > 100, bytes[0] == 0xff, bytes[1] == 0xd8, bytes[end] == 0xff, bytes[end + 1] == 0xd9 else { return nil }
  var at = 2, width = 0, height = 0, every = 0, tables: [Int: Codes] = [:], scales = Set<UInt8>()
  var parts: [(id: UInt8, across: Int, down: Int, scale: UInt8)] = []
  while at + 4 <= end {
    let marker = bytes[at + 1], next = at + 2 + (Int(bytes[at + 2]) << 8 | Int(bytes[at + 3]))
    guard bytes[at] == 0xff, next >= at + 4, next <= end else { return nil }
    at += 4
    switch marker {
    case 0xe0...0xef, 0xfe: break
    case 0xdb:
      while at < next {
        guard at + 65 <= next, bytes[at] < 4 else { return nil } // so eight bits each
        scales.insert(bytes[at]); at += 65
      }
    case 0xc4:
      while at < next {
        guard at + 17 <= next, [0, 1, 16, 17].contains(bytes[at]) else { return nil }
        let count = bytes[at + 1...at + 16].reduce(0) { $0 + Int($1) }
        guard at + 17 + count <= next, let codes = Codes(bytes[at + 1...at + 16], bytes[at + 17..<at + 17 + count]) else { return nil }
        tables[Int(bytes[at])] = codes; at += 17 + count
      }
    case 0xdd:
      guard next == at + 2 else { return nil }
      every = Int(bytes[at]) << 8 | Int(bytes[at + 1])
    case 0xc0:
      guard parts.isEmpty, next >= at + 6, bytes[at] == 8, [1, 3].contains(bytes[at + 5]), next == at + 6 + 3 * Int(bytes[at + 5]) else { return nil }
      height = Int(bytes[at + 1]) << 8 | Int(bytes[at + 2]); width = Int(bytes[at + 3]) << 8 | Int(bytes[at + 4])
      guard (minSide...maxSide).contains(width), (minSide...maxSide).contains(height) else { return nil }
      for i in stride(from: at + 6, to: next, by: 3) {
        let across = Int(bytes[i + 1] >> 4), down = Int(bytes[i + 1] & 15)
        guard (1...2).contains(across), (1...2).contains(down), !parts.contains(where: { $0.id == bytes[i] }) else { return nil }
        parts.append((bytes[i], across, down, bytes[i + 2]))
      }
    case 0xda:
      guard !parts.isEmpty, Int(bytes[at]) == parts.count, next == at + 4 + 2 * parts.count, bytes[next - 3] == 0, bytes[next - 2] == 63, bytes[next - 1] == 0 else { return nil }
      var blocks: [(Codes, Codes)] = []
      for (i, part) in parts.enumerated() {
        let use = bytes[at + 2 + 2 * i]
        guard bytes[at + 1 + 2 * i] == part.id, scales.contains(part.scale), let dc = tables[Int(use >> 4)], use >> 4 < 2, let ac = tables[16 + Int(use & 15)], use & 15 < 2 else { return nil }
        // One part alone is laid out block by block, whatever its shape says.
        blocks += Array(repeating: (dc, ac), count: parts.count == 1 ? 1 : part.across * part.down)
      }
      let wide = parts.count == 1 ? 8 : 8 * parts.map { $0.across }.max()!, high = parts.count == 1 ? 8 : 8 * parts.map { $0.down }.max()!
      let units = ((width + wide - 1) / wide) * ((height + high - 1) / high)
      var bits = Bits(bytes: bytes, at: next)
      for unit in 0..<units {
        if every > 0 && unit > 0 && unit % every == 0 {
          guard bits.at + 2 <= end, bytes[bits.at] == 0xff, Int(bytes[bits.at + 1]) == 0xd0 + (unit / every - 1) % 8 else { return nil }
          bits.at += 2; bits.left = 0
        }
        for (dc, ac) in blocks where !bits.block(dc, ac) { return nil }
      }
      return bits.at == end ? (width, height) : nil
    default: return nil
    }
    at = next
  }
  return nil
}

func decode(_ data: Data) -> CGImage? {
  let options = [kCGImageSourceShouldCache: false, kCGImageSourceTypeIdentifierHint: "public.jpeg"] as CFDictionary
  guard let (width, height) = size(of: data), let source = CGImageSourceCreateWithData(data as CFData, options),
    CGImageSourceGetType(source) as String? == "public.jpeg", CGImageSourceGetCount(source) == 1,
    let image = CGImageSourceCreateImageAtIndex(source, 0, options), image.width == width, image.height == height,
    CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { return nil }
  return image
}

// The picture drawn anew, and a copy of its pixels: red, green, blue and one
// unused byte. A copy, because the memory of the context goes with the context.
func draw(_ image: CGImage, _ width: Int, _ height: Int) -> (CGImage, [UInt8])? {
  guard let space = CGColorSpace(name: CGColorSpace.sRGB), let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
    space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue), let pixels = context.data else { return nil }
  context.interpolationQuality = .medium
  context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
  let copy = [UInt8](UnsafeRawBufferPointer(start: pixels, count: width * height * 4))
  return context.makeImage().map { ($0, copy) }
}

// Black, white or flat pictures say nothing, whatever the classifier makes of them.
func plain(_ image: CGImage) -> Bool {
  guard let (_, pixels) = draw(image, 32, 32) else { return true }
  var sum = 0.0, squares = 0.0
  for i in 0..<1024 {
    let light = Double(pixels[i * 4]) * 0.3 + Double(pixels[i * 4 + 1]) * 0.6 + Double(pixels[i * 4 + 2]) * 0.1
    sum += light; squares += light * light
  }
  let mean = sum / 1024
  return mean < 8 || max(0, squares / 1024 - mean * mean).squareRoot() < 6
}

func observe(_ image: CGImage) -> [VNClassificationObservation]? {
  let request = VNClassifyImageRequest()
  request.revision = VNClassifyImageRequestRevision2
  do { try VNImageRequestHandler(cgImage: image, options: [:]).perform([request]) } catch { return nil }
  return request.results
}

func sure(_ seen: VNClassificationObservation) -> Bool {
  return seen.hasPrecisionRecallCurve && points.contains { seen.hasMinimumPrecision(right, forRecall: $0) }
}

func clues(_ image: CGImage) -> [String]? {
  if plain(image) { return [] }
  guard let results = observe(image) else { return nil }
  let seen = results.filter { words[$0.identifier] != nil && $0.confidence >= floor && sure($0) }
  return seen.count > most ? [] : seen.sorted { $0.confidence > $1.confidence }.map { words[$0.identifier]! }
}

// Two bytes each for the width and height of the preview, its pixels, and the
// new JPEG without the parts that can hold metadata.
func still(_ image: CGImage) -> Data? {
  // At most 96 on the longer side, and an even height.
  let side = max(96, image.width, image.height), width = max(1, image.width * 96 / side), height = max(2, image.height * 96 / side / 2 * 2)
  guard let (copy, _) = draw(image, image.width, image.height), let (_, small) = draw(copy, width, height) else { return nil }
  let made = NSMutableData()
  guard let target = CGImageDestinationCreateWithData(made, "public.jpeg" as CFString, 1, nil) else { return nil }
  CGImageDestinationAddImage(target, copy, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
  guard CGImageDestinationFinalize(target) else { return nil }
  let bytes = [UInt8](made as Data)
  var out = Data([UInt8(width >> 8), UInt8(width & 255), UInt8(height >> 8), UInt8(height & 255)]), at = 2
  for i in 0..<width * height { out.append(contentsOf: [small[i * 4], small[i * 4 + 1], small[i * 4 + 2]]) }
  out.append(contentsOf: [0xff, 0xd8])
  while at + 4 <= bytes.count, bytes[at] == 0xff {
    let marker = bytes[at + 1], end = at + 2 + (Int(bytes[at + 2]) << 8 | Int(bytes[at + 3]))
    guard end <= bytes.count else { return nil }
    if marker == 0xda { out.append(contentsOf: bytes[at...]); return out }
    if !(0xe0...0xef).contains(marker) && marker != 0xfe { out.append(contentsOf: bytes[at..<end]) }
    at = end
  }
  return nil
}

func answer(_ ids: [String]) { send(Data("{\"v\":1,\"clues\":[\(ids.map { "\"\($0)\"" }.joined(separator: ","))]}\n".utf8)) }

guard CommandLine.arguments.count == 2 else { quit(2) }
let task = CommandLine.arguments[1]
guard ["classify", "still", "check"].contains(task) else { quit(2) }
confine()
if task == "check" {
  guard let space = CGColorSpace(name: CGColorSpace.sRGB), let context = CGContext(data: nil, width: 320, height: 180, bitsPerComponent: 8, bytesPerRow: 1280, space: space,
    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { quit() }
  context.setFillColor(CGColor(srgbRed: 0.9, green: 0.6, blue: 0.2, alpha: 1)); context.fill(CGRect(x: 40, y: 30, width: 120, height: 90))
  let known = Set((try? VNClassifyImageRequest().supportedIdentifiers()) ?? [])
  guard confined(), words.keys.allSatisfy(known.contains), let image = context.makeImage(), observe(image) != nil else { quit() }
  answer([])
  quit(0)
}
guard let image = decode(readInput()) else { quit() }
if task == "still" {
  guard !plain(image), let made = still(image) else { quit() }
  send(made)
} else {
  guard let ids = clues(image) else { quit() }
  answer(ids)
}
quit(0)
