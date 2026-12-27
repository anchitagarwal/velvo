/* SPDX-License-Identifier: GPL-3.0-or-later
 * Bounded ISO BMFF track discovery. Media stays on the native video pipeline.
 */
(function (A) {
  'use strict';
  var MAX_MOOV = 16 * 1024 * 1024, MAX_BOXES = 128;
  function uint(b, p) { return b[p] * 16777216 + b[p + 1] * 65536 + b[p + 2] * 256 + b[p + 3]; }
  function str(b, p, n) {
    var s = '';
    for (var i = p; i < p + n && b[i]; i++) s += String.fromCharCode(b[i]);
    try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
  }
  function header(b, p, end) {
    if (p + 8 > end) throw new Error('Eksik MP4 kutusu');
    var size = uint(b, p), head = 8;
    if (size === 1) {
      if (p + 16 > end) throw new Error('Eksik MP4 kutusu');
      size = uint(b, p + 8) * 4294967296 + uint(b, p + 12); head = 16;
    }
    if (size && (size < head || size > 9007199254740991)) throw new Error('Geçersiz MP4 kutusu');
    return { type: str(b, p + 4, 4), size: size, head: head, start: p + head };
  }
  function boxes(b, start, end) {
    var out = [];
    while (start < end) {
      var h = header(b, start, end);
      h.end = h.size ? start + h.size : end;
      if (h.end > end || out.length >= 4096) throw new Error('Eksik MP4 verisi');
      out.push(h); start = h.end;
    }
    return out;
  }
  function child(b, parent, type) {
    var list = boxes(b, parent.start, parent.end);
    for (var i = 0; i < list.length; i++) if (list[i].type === type) return list[i];
    return null;
  }
  function need(box, bytes) {
    if (!box || box.start + bytes > box.end) throw new Error('Eksik MP4 kanal bilgisi');
    return box.start;
  }
  function timescale(b, box) {
    var version = b[need(box, 1)];
    if (version > 1) throw new Error('Invalid media timescale');
    var scale = uint(b, need(box, version ? 24 : 16) + (version ? 20 : 12));
    if (!scale) throw new Error('Invalid media timescale');
    return scale;
  }

  function table(b, parent, type, stride) {
    var box = child(b, parent, type);
    var start = need(box, 8), count = uint(b, start + 4);
    if (count > 20000) throw new Error('Too many subtitle table entries');
    need(box, 8 + count * stride);
    return { start: start + 8, count: count };
  }

  function sampleIndex(b, moov, track, stbl, mdhd, total) {
    var scale = timescale(b, mdhd), shift = 0, lower = 0, upper = Infinity;
    var edts = child(b, track, 'edts'), edit = edts && child(b, edts, 'elst');
    if (edit) {
      var p = need(edit, 8), version = b[p], count = uint(b, p + 4);
      var width = version === 1 ? 20 : 12;
      if (version > 1 || count > 2 || !count) return null;
      need(edit, 8 + count * width);
      var movieScale = timescale(b, child(b, moov, 'mvhd'));
      var movieTime = 0, found = false;
      for (var i = 0; i < count; i++) {
        var at = p + 8 + i * width;
        var duration = version ? uint(b, at) * 4294967296 + uint(b, at + 4) : uint(b, at);
        var media = version ? (uint(b, at + 8) | 0) * 4294967296 + uint(b, at + 12) : uint(b, at + 4) | 0;
        if (uint(b, at + width - 4) !== 65536) return null;
        if (media === -1 && !found) { movieTime += duration / movieScale; continue; }
        if (media < 0 || found || duration > 9007199254740991 || media > 9007199254740991) return null;
        found = true;
        lower = movieTime; upper = lower + duration / movieScale;
        shift = lower - media / scale;
      }
      if (!found) return null;
    }
    // Composition offsets and compact sample sizes require a different index.
    if (child(b, stbl, 'ctts')) return null;
    var sizes = child(b, stbl, 'stsz'), sz = need(sizes, 12);
    var fixed = uint(b, sz + 4), samples = uint(b, sz + 8);
    if (!samples || samples > 20000) return null;
    if (!fixed) need(sizes, 12 + samples * 4);
    var timing = table(b, stbl, 'stts', 8), mapping = table(b, stbl, 'stsc', 12);
    var wide = !!child(b, stbl, 'co64'), stride = wide ? 8 : 4;
    var offsets = table(b, stbl, wide ? 'co64' : 'stco', stride);
    if (!timing.count || !mapping.count || !offsets.count || uint(b, mapping.start) !== 1) return null;

    var cues = [], sample = 0, time = 0, run = 0, left = uint(b, timing.start), map = 0;
    for (var chunk = 1; chunk <= offsets.count; chunk++) {
      var next = mapping.start + (map + 1) * 12;
      if (map + 1 < mapping.count && uint(b, next) === chunk) map++;
      var row = mapping.start + map * 12;
      var perChunk = uint(b, row + 4);
      if (!perChunk || perChunk > samples - sample || uint(b, row + 8) !== 1) return null;
      var o = offsets.start + (chunk - 1) * stride;
      var offset = wide ? uint(b, o) * 4294967296 + uint(b, o + 4) : uint(b, o);
      for (var j = 0; j < perChunk; j++, sample++) {
        if (!left) {
          if (++run >= timing.count) return null;
          left = uint(b, timing.start + run * 8);
          if (!left) return null;
        }
        var size = fixed || uint(b, sz + 12 + sample * 4);
        var delta = uint(b, timing.start + run * 8 + 4);
        if (size > 65536 || offset + size > total) return null;
        var start = Math.max(lower, time / scale + shift);
        time += delta; left--;
        var end = Math.min(upper, time / scale + shift);
        if (size > 2 && end > start) cues.push({ start: start, end: end, offset: offset, size: size });
        offset += size;
      }
    }
    return sample === samples && !left && run === timing.count - 1 && map === mapping.count - 1 ? cues : null;
  }

  // ---- The frame size, for version labels
  // Read only from a complete header that leaves no doubt. Everything here
  // throws on what is missing, repeated or malformed, and the caller then
  // goes without a size. work.left bounds the boxes looked at in all.

  // The boxes in box of the given types, by type; others are only counted.
  function pick(b, box, types, work) {
    var out = {}, pos = box.start;
    while (pos < box.end) {
      if (!work.left--) throw new Error('Too many MP4 boxes');
      var h = header(b, pos, box.end);
      h.end = h.size ? pos + h.size : box.end;
      if (h.end > box.end) throw new Error('Incomplete MP4 box');
      if (types.indexOf(h.type) >= 0) (out[h.type] || (out[h.type] = [])).push(h);
      pos = h.end;
    }
    return out;
  }
  function only(found, type) {
    if (!found[type] || found[type].length !== 1) throw new Error('Ambiguous MP4 track');
    return found[type][0];
  }
  function sure(ok) { if (!ok) throw new Error('Unclear MP4 picture'); }
  function length(box) { return box.end - box.start; }
  // Whether nine matrix fields leave the picture as it is stored.
  function upright(b, p) {
    return [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824].every(function (value, i) { return uint(b, p + i * 4) === value; });
  }

  // The bits of a NAL unit from p to end, without the bytes that keep start
  // codes out of it. Reading past the end throws.
  function bitsOf(b, p, end) {
    var byte = 0, left = 0, zeros = 0, read = {};
    function bit() {
      if (!left) {
        if (zeros > 1 && b[p] === 3) { p++; zeros = 0; }
        sure(p < end);
        byte = b[p++];
        zeros = byte ? 0 : zeros + 1;
        left = 8;
      }
      return byte >> --left & 1;
    }
    read.u = function (count) { for (var value = 0; count > 0; count--) value = value * 2 + bit(); return value; };
    // An Exp-Golomb number. Signed ones are only ever skipped, as these.
    read.ue = function () {
      var count = 0;
      while (!bit()) sure(++count < 32);
      return Math.pow(2, count) - 1 + read.u(count);
    };
    return read;
  }
  // width by height without its cropping, given in units of x by y.
  function cropped(read, width, height, x, y) {
    if (read.u(1)) {
      width -= x * (read.ue() + read.ue());
      height -= y * (read.ue() + read.ue());
    }
    return {width: width, height: height};
  }
  // The picture size a sequence parameter set states. Nothing after the
  // cropping is read. Scaling lists come before it and are not supported.
  function avcSize(b, p, end) {
    var read = bitsOf(b, p + 1, end), profile = read.u(8), chroma = 1, count;
    read.u(16); read.ue();
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 134, 135, 138, 139].indexOf(profile) >= 0) {
      chroma = read.ue();
      sure(chroma < 4);
      if (chroma === 3 && read.u(1)) chroma = 0;
      read.ue(); read.ue();
      sure(!(read.u(2) & 1));
    }
    read.ue();
    var order = read.ue();
    sure(order < 3);
    if (!order) read.ue();
    if (order === 1) {
      read.u(1); read.ue(); read.ue();
      count = read.ue();
      for (sure(count < 256); count > 0; count--) read.ue();
    }
    read.ue(); read.u(1);
    var width = (read.ue() + 1) * 16, lines = (read.ue() + 1) * 16, fields = read.u(1) ? 1 : 2;
    if (fields === 2) read.u(1);
    read.u(1);
    return cropped(read, width, lines * fields, chroma === 1 || chroma === 2 ? 2 : 1, (chroma === 1 ? 2 : 1) * fields);
  }
  function hevcSize(b, p, end) {
    var read = bitsOf(b, p + 2, end), layers, i, sizes = 0;
    read.u(4);
    layers = read.u(3);
    sure(layers < 7);
    read.u(1); read.u(96); // profile, tier and level, then those of each sub-layer
    for (i = 0; i < layers; i++) sizes += read.u(1) * 88 + read.u(1) * 8;
    if (layers) read.u(2 * (8 - layers));
    read.u(sizes); read.ue();
    var chroma = read.ue();
    sure(chroma < 4);
    if (chroma === 3) read.u(1);
    var width = read.ue(), height = read.ue();
    return cropped(read, width, height, chroma === 1 || chroma === 2 ? 2 : 1, chroma === 1 ? 2 : 1);
  }

  // count parameter sets of one NAL unit type, each after its 16-bit length
  // and given to see, if any. AVC ones must be marked as referred to, HEVC
  // ones need a temporal ID, and those that apply to the whole base layer
  // must belong to it, video and sequence ones without a sub-layer.
  function parameterSets(b, p, end, count, type, hevc, see) {
    for (; count > 0; count--) {
      sure(p + 3 <= end);
      var size = b[p] * 256 + b[p + 1], head = b[p + 2];
      sure(size >= 3 && p + 2 + size <= end && !(head & 128) && (hevc ? head >> 1 : head & 31) === type);
      if (!hevc) sure(head & 96);
      else sure(b[p + 3] & 7 && (type < 32 || type > 34 || !(head & 1) && b[p + 3] < 8 && (type === 34 || b[p + 3] === 1)));
      if (see) see(p + 2, p + 2 + size);
      p += 2 + size;
    }
    return p;
  }
  // An AVC or HEVC decoder configuration record, from its first field to
  // its last byte, with every parameter set a decoder needs. see: given
  // each sequence parameter set.
  var RECORDS = {
    avcC: function (b, p, end, see) {
      sure(end - p >= 7 && b[p] === 1 && (b[p + 4] & 3) !== 2 && b[p + 5] & 31);
      var at = parameterSets(b, p + 6, end, b[p + 5] & 31, 7, false, see);
      sure(at < end && b[at]);
      at = parameterSets(b, at + 1, end, b[at], 8);
      // High profiles add their sample format. Older writers leave it out.
      if (at === end) return;
      sure([66, 77, 88].indexOf(b[p + 1]) < 0 && at + 4 <= end);
      sure(parameterSets(b, at + 4, end, b[at + 3], 13) === end);
    },
    hvcC: function (b, p, end, see) {
      sure(end - p >= 23 && b[p] === 1 && (b[p + 21] & 3) !== 2);
      var at = p + 23, found = {};
      for (var arrays = b[p + 22]; arrays > 0; arrays--) {
        sure(at + 3 <= end);
        var type = b[at] & 63, count = b[at + 1] * 256 + b[at + 2];
        if (count) found[type] = true;
        at = parameterSets(b, at + 3, end, count, type, true, type === 33 ? see : null);
      }
      sure(at === end && found[32] && found[33] && found[34]);
    }
  };
  // Throws unless the avcC or hvcC record from start to end is whole and all
  // its sequence parameter sets state this size. MKV keeps the same records.
  A.checkCodecSize = function (type, b, start, end, width, height) {
    sure(end - start <= 65536);
    RECORDS[type](b, start, end, function (from, to) {
      var size = (type === 'avcC' ? avcSize : hevcSize)(b, from, to);
      sure(size.width === width && size.height === height);
    });
  };
  var CODECS = {avc1: 'avcC', avc3: 'avcC', dva1: 'avcC', dvav: 'avcC', hvc1: 'hvcC', hev1: 'hvcC', dvh1: 'hvcC', dvhe: 'hvcC'};
  var CONFIGS = ['avcC', 'hvcC', 'av1C', 'vpcC', 'vvcC', 'esds', 'lhvC', 'mvcC'];

  // Sample tables exactly as long as they say, which all describe the same
  // samples in the one sample entry: several, none of them empty and every
  // chunk where media can be, see place in A.probeMP4. At most 262,144 runs and 1,048,576
  // sizes are added up: three hours timed frame by frame, or more than four
  // at 60 frames a second.
  function checkSamples(b, tables, place) {
    function rows(box, stride) {
      var p = need(box, 8), count = uint(b, p + 4);
      sure(!uint(b, p) && count && length(box) === 8 + count * stride);
      return {start: p + 8, end: box.end, count: count};
    }
    var times = rows(only(tables, 'stts'), 8), runs = rows(only(tables, 'stsc'), 12), wide = !!tables.co64;
    sure(!tables.stco === wide);
    var chunks = wide ? rows(only(tables, 'co64'), 8) : rows(only(tables, 'stco'), 4);
    sure(!tables.stsz !== !tables.stz2);
    var sizes = only(tables, tables.stsz ? 'stsz' : 'stz2'), p = need(sizes, 12), fixed = uint(b, p + 4), count = uint(b, p + 8), bits = fixed ? 0 : 32;
    if (tables.stz2) { sure(fixed === 4 || fixed === 8 || fixed === 16); bits = fixed; fixed = 0; }
    sure(!uint(b, p) && length(sizes) === 12 + Math.ceil(count * bits / 8) && count > 1);
    sure(times.count + runs.count <= 262144 && (fixed ? chunks.count : count) <= 1048576);
    var seen = 0, each, sample = 0, list = p + 12;
    sure(place.media.length <= 8);
    function held(start, end) {
      if (start >= place.after) return end <= place.total;
      for (var i = 0; i < place.media.length; i++) if (start >= place.media[i].start && end <= place.media[i].end) return true;
      return false;
    }
    function next() {
      var i = sample++, size = bits === 32 ? uint(b, list + i * 4) : bits === 16 ? b[list + i * 2] * 256 + b[list + i * 2 + 1] :
        bits === 8 ? b[list + i] : b[list + (i >> 1)] >> (i & 1 ? 0 : 4) & 15;
      sure(size);
      return size;
    }
    for (p = times.start; p < times.end; p += 8) {
      each = uint(b, p);
      seen += each;
      sure(each && seen <= count);
    }
    sure(seen === count && uint(b, runs.start) === 1);
    for (p = runs.start, seen = 0; p < runs.end; p += 12) {
      var chunk = uint(b, p), last = p + 12 < runs.end ? uint(b, p + 12) : chunks.count + 1;
      each = uint(b, p + 4);
      seen += (last - chunk) * each;
      sure(last > chunk && last <= chunks.count + 1 && each && seen <= count && uint(b, p + 8) === 1);
      for (; chunk < last; chunk++) {
        var at = chunks.start + (chunk - 1) * (wide ? 8 : 4), start = wide ? uint(b, at) * 4294967296 + uint(b, at + 4) : uint(b, at), end = start;
        if (fixed) end += each * fixed;
        else for (var i = 0; i < each; i++) end += next();
        sure(held(start, end));
      }
    }
    sure(seen === count);
  }

  // The size of the file's only picture track: one enabled video track of
  // several samples in AVC or HEVC with its one configuration record, which
  // states the same size, shown as stored, without rotation, cropping,
  // stretched pixels or stereo. Stills, cover art, fragments and other
  // codecs give none, and so does a track with display sizes of its own.
  function videoSize(b, moov, place) {
    var work = {left: 4096}, top = pick(b, moov, ['mvhd', 'trak', 'mvex'], work), picture = null;
    sure(!top.mvex);
    (top.trak || []).forEach(function (trak) {
      var parts = pick(b, trak, ['tkhd', 'mdia', 'tapt'], work), mdia = pick(b, only(parts, 'mdia'), ['hdlr', 'minf'], work);
      var handler = str(b, need(only(mdia, 'hdlr'), 12) + 8, 4);
      if (!/^(?:vide|pict|auxv)$/.test(handler)) return;
      sure(!picture && handler === 'vide' && !parts.tapt);
      picture = {tkhd: only(parts, 'tkhd'), minf: only(mdia, 'minf')};
    });
    sure(picture);
    var mvhd = only(top, 'mvhd'), movie = need(mvhd, 1), track = need(picture.tkhd, 4), wide = b[track] === 1;
    sure(length(mvhd) === (b[movie] ? 112 : 100) && b[movie] <= 1 && length(picture.tkhd) === (wide ? 96 : 84) && b[track] <= 1 && b[track + 3] & 1);
    track += wide ? 52 : 40;
    sure(upright(b, movie + (b[movie] ? 48 : 36)) && upright(b, track));
    var stbl = only(pick(b, picture.minf, ['stbl'], work), 'stbl');
    var tables = pick(b, stbl, ['stsd', 'stts', 'stsc', 'stco', 'co64', 'stsz', 'stz2'], work);
    var stsd = only(tables, 'stsd'), p = need(stsd, 16), entry = header(b, p + 8, stsd.end);
    entry.end = p + 8 + entry.size;
    sure(!uint(b, p) && uint(b, p + 4) === 1 && entry.end === stsd.end && Object.prototype.hasOwnProperty.call(CODECS, entry.type));
    var at = need(entry, 78), width = b[at + 24] * 256 + b[at + 25], height = b[at + 26] * 256 + b[at + 27];
    sure(uint(b, track + 36) === width * 65536 && uint(b, track + 40) === height * 65536);
    var details = pick(b, {start: at + 78, end: entry.end}, CONFIGS.concat(['pasp', 'clap', 'st3d', 'sv3d', 'vexu']), work);
    sure(!details.clap && !details.st3d && !details.sv3d && !details.vexu);
    sure(CONFIGS.filter(function (type) { return details[type]; }).length === 1);
    var config = only(details, CODECS[entry.type]);
    A.checkCodecSize(CODECS[entry.type], b, config.start, config.end, width, height);
    if (details.pasp) {
      var pasp = need(only(details, 'pasp'), 8);
      sure(length(details.pasp[0]) === 8 && uint(b, pasp) && uint(b, pasp) === uint(b, pasp + 4));
    }
    checkSamples(b, tables, place);
    return {width: width, height: height};
  }

  function parse(b, total, place) {
    var moov = boxes(b, 0, b.length)[0], audio = [], subs = [];
    var tracks = boxes(b, moov.start, moov.end);
    tracks.forEach(function (t) {
      if (t.type !== 'trak') return;
      var mdia = child(b, t, 'mdia');
      if (!mdia) throw new Error('Eksik MP4 kanal bilgisi');
      var hd = child(b, mdia, 'hdlr'), handler = str(b, need(hd, 12) + 8, 4);
      // QuickTime chapter tracks use handler=text, codec=text; they are not subtitles.
      if (handler !== 'soun' && handler !== 'sbtl' && handler !== 'subt' && handler !== 'text') return;
      var minf = child(b, mdia, 'minf'); need(minf, 0);
      var stbl = child(b, minf, 'stbl'); need(stbl, 0);
      var sd = child(b, stbl, 'stsd'), p = need(sd, 16);
      if (uint(b, p + 4) < 1) throw new Error('Eksik MP4 codec bilgisi');
      var entries = boxes(b, p + 8, sd.end), codec = entries[0].type;
      if (handler === 'text' && codec !== 'tx3g' && codec !== 'wvtt' && codec !== 'stpp') return;
      var mdhd = child(b, mdia, 'mdhd'), d = need(mdhd, 1), version = b[d];
      if (version > 1) throw new Error('Bilinmeyen MP4 sürümü');
      var lp = need(mdhd, version ? 34 : 22) + (version ? 32 : 20);
      var l = b[lp] * 256 + b[lp + 1];
      var lang = l ? String.fromCharCode(96 + ((l >> 10) & 31), 96 + ((l >> 5) & 31), 96 + (l & 31)) : 'und';
      var name = str(b, hd.start + 24, hd.end - hd.start - 24);
      var udta = child(b, t, 'udta'), title = udta && child(b, udta, 'name');
      if (title) name = str(b, title.start, title.end - title.start);
      var list = handler === 'soun' ? audio : subs;
      var info = { lang: lang, name: name, codec: codec, type: handler === 'soun' ? 'ses' : 'altyazı', def: false, forced: false };
      if (list === subs && codec === 'tx3g' && entries.length === 1) {
        try { info.samples = sampleIndex(b, moov, t, stbl, mdhd, total); } catch (e) { /* Use native selection when the index cannot be read. */ }
      }
      list.push(info);
    });
    var video = null;
    try { video = videoSize(b, moov, place); } catch (e) { /* The size is optional; the tracks above stand. */ }
    return { status: 'tamam', container: 'mp4', totalBytes: total, audio: audio, subs: subs, video: video };
  }

  // Only opt in when the sniffed bytes identify a bounded, front-loaded moov.
  A.frontMoov = function (b) {
    try {
      for (var pos = 0, i = 0; i < MAX_BOXES && pos + 8 <= b.length; i++) {
        var h = header(b, pos, b.length);
        if (!h.size || h.type === 'mdat' || h.type === 'moof') break;
        if (h.type === 'moov') return h.size <= MAX_MOOV ? {offset:pos, size:h.size} : null;
        pos += h.size;
      }
    } catch (e) { /* The regular reader handles split headers. */ }
    return null;
  };

  // Whether the bytes read from the start of a file, if any, show another
  // index or a fragment from place.after on, or leave that open. Only
  // top-level headers count. The media boxes seen join place.media, and
  // place.after moves past every box seen and the header, 8 bytes or more,
  // of the next one.
  function indexAfter(b, place) {
    var pos = place.after;
    try {
      for (var i = 0; pos + 8 <= b.length; i++) {
        var type = str(b, pos + 4, 4);
        if (i >= MAX_BOXES || /^moo[vf]$/.test(type)) return true;
        if (uint(b, pos) === 1 && pos + 16 > b.length) { place.after = pos + 16; return type !== 'mdat'; }
        var h = header(b, pos, b.length);
        pos = h.size ? pos + h.size : place.total;
        if (type === 'mdat') place.media.push({start: h.start, end: Math.min(pos, place.total)});
      }
      // Its length field alone tells a longer header, or that it is damaged.
      var field = pos + 4 <= b.length ? uint(b, pos) : 0;
      place.after = pos + (field === 1 ? 16 : 8);
      return field > 1 && field < 8;
    } catch (e) { return true; }
  }

  // video in a result is the frame size its bytes show, or null when they
  // were read and show none. A result without it read nothing: the transfer
  // failed or the server ignored the range.
  A.probeMP4 = function (url, cb, prefix, fileSize) {
    var complete = false, count = 0, total = fileSize || null, pending;
    // The media boxes passed on the way to the index, and after it those the
    // first read shows. Other boxes seen, and the index itself, hold no
    // samples; what lies past them is not known.
    var media = [];
    function finish(res) { if (!complete) { complete = true; cb(res); } }
    function fail(msg) { finish({ status: 'hata', audio: [], subs: [], msg: msg, video: null }); }
    function read(start, length, callback) {
      if (++count > MAX_BOXES) { fail('Çok fazla MP4 kutusu'); return; }
      var xhr = pending = new XMLHttpRequest(), done = false;
      function error(msg) { if (!done && !complete) { done = true; xhr.abort(); finish({ status: 'hata', audio: [], subs: [], msg: msg }); } }
      xhr.open('GET', url, true);
      xhr.setRequestHeader('Range', 'bytes=' + start + '-' + (start + length - 1));
      xhr.responseType = 'arraybuffer';
      // A local index can still be arriving from the provider. The relay
      // handles stalled upstream reads and hands the same transfer to playback.
      xhr.timeout = /^http:\/\/127\.0\.0\.1:/.test(url) ? 60000 : 20000;
      xhr.onprogress = function (e) { if (e.loaded > length) error('Sunucu byte aralığını desteklemiyor'); };
      xhr.onerror = function () { error('Bağlantı hatası'); };
      xhr.ontimeout = function () { error('Zaman aşımı'); };
      xhr.onload = function () {
        if (done || complete) return;
        var m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(xhr.getResponseHeader('Content-Range') || '');
        var b = new Uint8Array(xhr.response || []);
        if (xhr.status !== 206 || !m || +m[1] !== start || +m[2] !== start + b.length - 1 ||
            b.length !== Math.min(length, +m[3] - start) || +m[3] > 9007199254740991 ||
            (total !== null && total !== +m[3])) { error('Sunucu byte aralığını desteklemiyor'); return; }
        total = +m[3]; done = true;
        try { callback(b); } catch (e) { fail(e.message); }
      };
      try { xhr.send(); } catch (e) { error('Bağlantı hatası'); }
    }
    // Walk adjacent headers in the bytes already fetched for container detection.
    // A range response still verifies the file length before we index samples.
    function scan(offset, depth) {
      if (depth >= MAX_BOXES) { fail('Çok fazla MP4 kutusu'); return; }
      function inspect(b) {
        var h = header(b, 0, b.length);
        if (offset === 0 && h.type !== 'ftyp') { finish({ status: 'yok', audio: [], subs: [], video: null }); return; }
        var size = h.size || (total && total - offset);
        if (!size || (total && offset + size > total)) { fail('Eksik MP4 verisi'); return; }
        if (h.type === 'moov') {
          if (size > MAX_MOOV) { fail('MP4 kanal bilgisi çok büyük'); return; }
          var found = function (data) {
            var place = {media: media, after: offset + size, total: total}, unclear = indexAfter(prefix || [], place);
            var res = parse(data, total, place);
            if (unclear) res.video = null;
            finish(res);
          };
          if (total && b.length >= size) found(b.subarray(0, size));
          else read(offset, size, found);
        } else if (h.type === 'moof') {
          fail('Parçalı MP4 kanal bilgisi desteklenmiyor');
        } else if (total && offset + size >= total) {
          fail('MP4 kanal bilgisi bulunamadı');
        } else {
          if (h.type === 'mdat') media.push({start: offset + h.head, end: offset + size});
          scan(offset + size, depth + 1);
        }
      }
      if (prefix && offset + 16 <= prefix.length) inspect(prefix.subarray(offset));
      else read(offset, Math.min(16, total === null ? 16 : total - offset), inspect);
    }
    try { scan(0, 0); } catch (e) { fail(e.message); }
    return function () { complete = true; if (pending) pending.abort(); };
  };
}(App));
