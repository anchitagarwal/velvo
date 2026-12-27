// Small synthetic MP4 and MKV files: real container headers around empty
// media. Options replace or repeat single fields to make damaged, ambiguous
// or unsupported headers.
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };

// ---- ISO BMFF

const box = (type, ...parts) => { const data = Buffer.concat(parts); return Buffer.concat([u32(data.length + 8), Buffer.from(type, 'latin1'), data]); };
const full = (type, ...parts) => box(type, u32(0), ...parts);
const IDENTITY = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
const CONFIG = {avc1:'avcC', avc3:'avcC', hvc1:'hvcC', hev1:'hvcC', dvh1:'hvcC'};
// Codec records FFmpeg wrote for its own synthetic test pattern, by the size
// of the picture in them: x264, x265 and the Mac's encoders.
const hex = text => Buffer.from(text, 'hex');
const RECORDS = {
  avcC:hex('0164001fffe1001a6764001facd9405005bb011000000300100000030300f183196001000668ebe3cb22c0fdf8f800'),
  baseline:hex('0142c01fffe100196742c01fd9005005bb011000000300100000030300f183248001000568cb83cb20'),
  hvcC:hex('010160000000b000000000005df000fcfdf8f800000f03a00001001840010c01ffff016000000300b0000003000003005d170240a100010029420101016000000300b0' +
    '000003000003005da00280802d16205ee45914bff2e7f13fac05a810101004a2000100074401c072f05324')
};
const ENCODED = {
  'x264 720p':['avcC', 1280, 720, RECORDS.avcC], 'x264 baseline':['avcC', 1280, 720, RECORDS.baseline], 'Mac HEVC 720p':['hvcC', 1280, 720, RECORDS.hvcC],
  'x264 1080p':['avcC', 1920, 1080, hex('0142c028ffe100196742c028da01e0089f97011000000300100000030300f1832a01000468ce0fc8')],
  'x264 1080i':['avcC', 1920, 1080, hex('014d4028ffe10019674d4028f403c0227ef011000003000100000300301f162ea001000468de0fc8')],
  'x264 4:2:2':['avcC', 1920, 1080, hex('017a0028ffe1001a677a0028b6cb403c0113f13808800000030080000018078c195001000468ce0fc8fefafa00')],
  'x264 4:4:4':['avcC', 1918, 1078, hex('01f40028ffe1001a67f40028919680780227b8bc0440000003004000000c03c60ca801000568ce0f1920fff8f800')],
  'x264 gray':['avcC', 1280, 718, hex('0164001fffe100196764001ff2d00a00b7f780b640000003004000000c03c60ca801000468ce0fc8fcf8f800')],
  'x264 scope':['avcC', 1920, 800, hex('01640028ffe1001a67640028acd94078065b011000000300100000030300f183196001000668ebe3cb22c0fdf8f800')],
  'Mac H.264 1080p':['avcC', 1920, 1080, hex('01640028ffe1000c27640028ac5680780227e54001000428ee3cb0fdf8f800')],
  'x265 1080p':['hvcC', 1920, 1080, hex('01022000000090000000000078f000fcfdfafa00000f03a00001001840010c01ffff022000000300900000030000030078959409a10001002d420101022000000300900000030000030078a003c0801107cad965654a4c2f016808000003000800000300c040a2000100064401c073c189')],
  'x265 2160p scope':['hvcC', 3840, 1606, hex('01022000000090000000000096f000fcfdfafa00000f03a00001001840010c01ffff022000000300900000030000030096959409a10001002d420101022000000300900000030000030096a001e0200651f336595952930bc05a020000030002000003003010a2000100064401c073c189')],
  'x265 4:2:2':['hvcC', 1918, 1078, hex('0104080000009d080000000078f000fcfef8f800000f03a00001001740010c01ffff0408000003009d08000003000078959409a10001002c4201010408000003009d08000003000078b003c0801107517965654a4c2f016808000003000800000300c040a2000100064401c073c189')],
  'x265 4:4:4':['hvcC', 1918, 1078, hex('0104080000009e080000000078f000fcfff8f800000f03a00001001740010c01ffff0408000003009e08000003000078959409a10001002c4201010408000003009e08000003000078900078100220ee2f2caca94985e02d010000030001000003001808a2000100084401c07318301890')],
  'x265 sub-layers':['hvcC', 1920, 1080, hex('01016000000090000000000078f000fcfdf8f800001b03a00001001e40010c04ffff01600000030090000003000003007800009594aca5650240a1000100314201040160000003009000000300000300780000a003c0801107cb965652b295952930bc05a02000000300200000030301a2000100064401c073c189')]
};

// Records for any other size, written field by field up to the cropping.
const bits = (n, count) => n.toString(2).padStart(count, '0');
const ue = n => { const text = (n + 1).toString(2); return '0'.repeat(text.length - 1) + text; };
// One NAL unit from its header bytes and fields, with the bytes 0, 0, 0-3 kept apart.
function nal(head, fields) {
  const text = fields + '1', bytes = Buffer.from(text.padEnd(Math.ceil(text.length / 8) * 8, '0').match(/.{8}/g).map(byte => parseInt(byte, 2))), out = [...head];
  for (const byte of bytes) { if (byte < 4 && !out[out.length - 1] && !out[out.length - 2] && out.length > 1) out.push(3); out.push(byte); }
  return Buffer.from(out);
}
const cropped = crop => crop.some(Boolean) ? '1' + crop.map(ue).join('') : '0';
const around = (n, unit) => Math.max(1, Math.ceil(n / unit));
// crop: left, right, top, bottom in pairs of pixels. format: the fields of
// the high profiles before the frame number. order: those of its type.
function avcSps({width, height, profile = 77, format = '', order = ue(0) + ue(0), crop = [0, (around(width, 16) * 16 - width) / 2, 0, (around(height, 16) * 16 - height) / 2].map(Math.floor)}) {
  return nal([0x67, profile, 0, 40], ue(0) + format + ue(0) + order + ue(1) + '0' + ue(around(width, 16) - 1) + ue(around(height, 16) - 1) + '11' + cropped(crop) + '0');
}
function hevcSps({width, height, crop = [0, (around(width, 8) * 8 - width) / 2, 0, (around(height, 8) * 8 - height) / 2].map(Math.floor)}) {
  return nal([0x42, 1], '0'.repeat(4) + '000' + '1' + bits(0x01600000, 32) + '0'.repeat(56) + bits(120, 8) + ue(0) + ue(1) + ue(around(width, 8) * 8) + ue(around(height, 8) * 8) + cropped(crop));
}
const units = list => list.map(unit => Buffer.concat([u16(unit.length), unit]));
const avcRecord = (...sps) => Buffer.concat([Buffer.from([1, 77, 0, 40, 255, 0xe0 | sps.length]), ...units(sps), Buffer.from([1]), ...units([hex('68ce0fc8')])]);
const hevcRecord = (...sps) => Buffer.concat([Buffer.from([1]), Buffer.alloc(20), Buffer.from([0xf3, 3]),
  ...[[32, [hex('40010c01')]], [33, sps], [34, [hex('4401c073')]]].map(([type, list]) => Buffer.concat([Buffer.from([type]), u16(list.length), ...units(list)]))]);
const recordFor = (config, size) => config === 'avcC' ? avcRecord(avcSps(size)) : config === 'hvcC' ? hevcRecord(hevcSps(size)) : Buffer.from([1, 100, 0, 40]);

function tkhd({width = 0, height = 0, version = 0, flags = 3, matrix = IDENTITY}) {
  return box('tkhd', Buffer.from([version, 0, 0, flags]), Buffer.alloc(version ? 32 : 20), Buffer.alloc(16), ...matrix.map(u32), u32(width * 65536), u32(height * 65536));
}
const mdhd = lang => full('mdhd', u32(0), u32(0), u32(1000), u32(600000), u16([...lang].reduce((v, c) => (v << 5) | (c.charCodeAt(0) - 96), 0)), u16(0));
const hdlr = (handler, name = '') => full('hdlr', u32(0), Buffer.from(handler, 'latin1'), Buffer.alloc(12), Buffer.from(name + '\0'));

// display: the size tkhd shows, when it differs from the coded one.
// extra: further boxes in the sample entry. entries: sample entries in all.
// again: names of boxes to repeat. record: the content of the config box,
// which otherwise states the same size.
// table: the sample size box, in place of one with a size per sample;
// fixed, compact: one size for all samples, or a stz2 with fields of that
// many bits. index: the other sample tables. Every sample is a few bytes in
// one chunk at MEDIA, the start of the media. boxes: more boxes in the track.
function videoTrack({width = 1920, height = 1080, display = [width, height], codec = 'avc1', config = CONFIG[codec], extra = [], entries = 1, samples = 240,
  handler = 'vide', version = 0, flags = 3, matrix, again = [], record = recordFor(config, {width, height}), fixed = 0, compact = 0, table, index = sampleIndex(samples), boxes = []} = {}) {
  const twice = (name, value) => again.includes(name) ? [value, value] : [value];
  const entry = box(codec, Buffer.alloc(6), u16(1), Buffer.alloc(16), u16(width), u16(height), u32(0x480000), u32(0x480000), u32(0), u16(1), Buffer.alloc(32), u16(24), u16(0xffff),
    ...(config ? twice(config, box(config, record)) : []), ...extra);
  const stsd = full('stsd', u32(entries), ...Array(entries).fill(entry));
  const sizes = table || (compact ? full('stz2', u32(compact), u32(samples), Buffer.alloc(Math.ceil(samples * compact / 8), compact === 16 ? u16(1) : compact === 8 ? 1 : 0x11)) :
    full('stsz', u32(fixed), u32(samples), ones(fixed ? 0 : samples)));
  const stbl = box('stbl', ...twice('stsd', stsd), ...index, ...twice('stsz', sizes));
  const mdia = box('mdia', mdhd('und'), ...twice('hdlr', hdlr(handler, 'Video')), box('minf', full('vmhd', Buffer.alloc(8)), ...twice('stbl', stbl)));
  return box('trak', ...twice('tkhd', tkhd({width:display[0], height:display[1], version, flags, matrix})), ...twice('mdia', mdia), ...boxes);
}
// Chunk offsets from here on count from the first byte of the media, wherever
// mp4() puts it.
const MEDIA = 0x7ed10000;
function place(moov, start) {
  for (const [type, stride] of [['stco', 4], ['co64', 8]]) for (let i = moov.indexOf(type); i >= 0; i = moov.indexOf(type, i + 1)) {
    for (let at = i + 8 + stride, left = moov.readUInt32BE(i + 8); left > 0 && at + 4 <= moov.length; left--, at += stride) {
      const offset = moov.readUInt32BE(at);
      if (offset >= MEDIA && offset < MEDIA + 65536) moov.writeUInt32BE(start + offset - MEDIA, at);
    }
  }
  return moov;
}
const ones = count => Buffer.alloc(count * 4, u32(1));
function sampleIndex(samples = 240) { return [full('stts', u32(1), u32(samples), u32(1)), full('stsc', u32(1), u32(1), u32(samples), u32(1)), full('stco', u32(1), u32(MEDIA))]; }
function plainTrack(handler, codec, lang = 'eng', name = '') {
  return box('trak', tkhd({}), box('mdia', mdhd(lang), hdlr(handler, name), box('minf', box('stbl', full('stsd', u32(1), box(codec, Buffer.alloc(28)))))));
}
const pasp = (h, v) => box('pasp', u32(h), u32(v));
function mvhd(matrix = IDENTITY) { return full('mvhd', u32(0), u32(0), u32(1000), u32(600000), u32(0x10000), u16(0x100), Buffer.alloc(10), ...matrix.map(u32), Buffer.alloc(24), u32(9)); }

// video: options of one video track, or a list of whole tracks. between:
// boxes after a leading index. long: the media has a 64-bit length.
function mp4({video = {}, front = true, head = [mvhd()], tracks = Array.isArray(video) ? video : [videoTrack(video)], more = [], media = 4096, between = [], long = false} = {}) {
  const moov = box('moov', ...head, ...tracks, plainTrack('soun', 'mp4a', 'eng', 'English'), plainTrack('sbtl', 'tx3g', 'hin', 'Hindi'), ...more);
  const ftyp = box('ftyp', Buffer.from('isom'), u32(0)), mdat = long ? Buffer.concat([u32(1), Buffer.from('mdat'), u32(0), u32(media + 16), Buffer.alloc(media)]) : box('mdat', Buffer.alloc(media));
  const padding = Buffer.concat(between), own = mdat.length - media;
  place(moov, front ? ftyp.length + moov.length + padding.length + own : ftyp.length + own);
  return Buffer.concat(front ? [ftyp, moov, padding, mdat] : [ftyp, mdat, moov]);
}

// ---- Matroska

function size(n, width = 1) {
  while (n >= 2 ** (7 * width) - 1) width++;
  const b = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) { b[i] = n % 256; n = Math.floor(n / 256); }
  b[0] |= 1 << (8 - width);
  return b;
}
const group = (id, ...parts) => { const data = Buffer.concat(parts); return Buffer.concat([Buffer.from(id, 'hex'), size(data.length), data]); };
const value = (id, n) => group(id, n < 256 ? Buffer.from([n]) : n < 65536 ? u16(n) : u32(n));
const UNKNOWN = Buffer.from('01ffffffffffffff', 'hex');

// picture: further elements of the Video element. fields: further elements
// of the track entry. record: its CodecPrivate, or null for none.
function mkvVideo({width = 1920, height = 1080, codec = 'V_MPEG4/ISO/AVC', type = 1, picture = [], fields = [], pictures = 1,
  record = /AVC$/.test(codec) ? recordFor('avcC', {width, height}) : /HEVC$/.test(codec) ? recordFor('hvcC', {width, height}) : null} = {}) {
  const sides = [...(width === null ? [] : [value('b0', width)]), ...(height === null ? [] : [value('ba', height)])];
  return group('ae', value('d7', 1), value('83', type), group('86', Buffer.from(codec)), ...(record ? [group('63a2', record)] : []), ...Array(pictures).fill(group('e0', ...sides, ...picture)), ...fields);
}
const mkvPlain = (number, type, codec, lang) => group('ae', value('d7', number), value('83', type), group('86', Buffer.from(codec)), group('22b59c', Buffer.from(lang)));

// before, after: elements around Tracks. cluster false leaves it out, or
// replaces it. end: elements after it.
const mkvCluster = (media = 4096, length) => { const data = Buffer.concat([value('e7', 0), Buffer.from('ec', 'hex'), size(media), Buffer.alloc(media)]); return Buffer.concat([Buffer.from('1f43b675', 'hex'), length || size(data.length), data]); };
function mkv({video = {}, tracks = Array.isArray(video) ? video : [mkvVideo(video)], before = [], after = [], cluster = true, end = [], unknown = false, media = 4096} = {}) {
  const list = group('1654ae6b', ...tracks, mkvPlain(2, 2, 'A_AAC', 'eng'), mkvPlain(3, 17, 'S_TEXT/UTF8', 'hin'));
  const data = Buffer.concat([group('1549a966', value('2ad7b1', 1000000)), ...before, list, ...after, ...(cluster === true ? [mkvCluster(media)] : cluster ? [cluster] : []), ...end]);
  return Buffer.concat([group('1a45dfa3', group('4282', Buffer.from('matroska'))), Buffer.from('18538067', 'hex'), unknown ? UNKNOWN : size(data.length, 8), data]);
}

module.exports = {u16, u32, box, full, RECORDS, ENCODED, ue, nal, avcSps, hevcSps, avcRecord, hevcRecord, ones, MEDIA, sampleIndex, videoTrack, plainTrack, pasp, mvhd, mp4, group, value, size, UNKNOWN, mkvCluster, mkvVideo, mkvPlain, mkv};
