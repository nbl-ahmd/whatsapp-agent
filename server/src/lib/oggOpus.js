import { randomInt } from "node:crypto";
import { setImmediate as breathe } from "node:timers/promises";
import OpusScript from "opusscript";

/**
 * 16-bit mono PCM to an Ogg Opus file, the one format WhatsApp plays as a voice
 * message. Opus does the compression; this file only adds the Ogg container
 * (RFC 3533 and RFC 7845).
 */

const FRAMES_PER_SECOND = 50;
const BITRATE = 32_000;
const PACKETS_PER_PAGE = 50;
// Compression is heavy for a small server: use a lighter setting, and let other
// requests in every fifth of a second of sound.
const SET_COMPLEXITY = 4010;
const COMPLEXITY = 3;
const FRAMES_PER_TURN = 10;
// Opus counts time at 48 kHz whatever rate went in. The first samples are
// encoder warm-up, which the player drops.
const TICKS_PER_FRAME = 48_000 / FRAMES_PER_SECOND;
const PRE_SKIP = 312;

const CRC = Array.from({ length: 256 }, (_, index) => {
  let value = index << 24;
  for (let bit = 0; bit < 8; bit += 1) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
  return value >>> 0;
});

function checksum(buffer) {
  let crc = 0;
  for (const byte of buffer) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
  return crc;
}

function page({ packets, serial, sequence, granule, first = false, last = false }) {
  const lacing = packets.flatMap((packet) => [
    ...Array(Math.floor(packet.length / 255)).fill(255),
    packet.length % 255,
  ]);
  const header = Buffer.alloc(27);
  header.write("OggS", 0, "latin1");
  header.writeUInt8((first ? 2 : 0) | (last ? 4 : 0), 5);
  header.writeBigUInt64LE(BigInt(granule), 6);
  header.writeUInt32LE(serial, 14);
  header.writeUInt32LE(sequence, 18);
  header.writeUInt8(lacing.length, 26);
  const whole = Buffer.concat([header, Buffer.from(lacing), ...packets]);
  whole.writeUInt32LE(checksum(whole), 22);
  return whole;
}

async function encodeFrames(pcm, sampleRate) {
  const samples = sampleRate / FRAMES_PER_SECOND;
  const bytes = samples * 2;
  const encoder = new OpusScript(sampleRate, 1, OpusScript.Application.VOIP);
  try {
    encoder.setBitrate(BITRATE);
    encoder.encoderCTL(SET_COMPLEXITY, COMPLEXITY);
    const packets = [];
    // One extra frame of silence covers the samples dropped at the start.
    for (let offset = 0; offset < pcm.length + bytes; offset += bytes) {
      const frame = Buffer.alloc(bytes);
      if (offset < pcm.length) pcm.copy(frame, 0, offset, Math.min(offset + bytes, pcm.length));
      packets.push(encoder.encode(frame, samples));
      if (packets.length % FRAMES_PER_TURN === 0) await breathe();
    }
    return packets;
  } finally {
    encoder.delete();
  }
}

// Encoders share one block of memory, so only one runs at a time.
let queue = Promise.resolve();

/**
 * @param {Buffer} pcm Little-endian 16-bit mono samples.
 * @returns {Promise<Buffer>}
 */
export async function encodeOggOpus(pcm, sampleRate = 24_000) {
  const turn = queue.then(() => encodeFrames(pcm, sampleRate));
  queue = turn.catch(() => {});
  const packets = await turn;
  const serial = randomInt(1, 2 ** 31);
  const length = Math.round((pcm.length / 2) * (48_000 / sampleRate));

  const head = Buffer.alloc(19);
  head.write("OpusHead", 0, "latin1");
  head.writeUInt8(1, 8);
  head.writeUInt8(1, 9);
  head.writeUInt16LE(PRE_SKIP, 10);
  head.writeUInt32LE(sampleRate, 12);
  const tags = Buffer.alloc(8 + 4 + 5 + 4);
  tags.write("OpusTags", 0, "latin1");
  tags.writeUInt32LE(5, 8);
  tags.write("voice", 12, "latin1");

  const pages = [
    page({ packets: [head], serial, sequence: 0, granule: 0, first: true }),
    page({ packets: [tags], serial, sequence: 1, granule: 0 }),
  ];
  for (let start = 0; start < packets.length; start += PACKETS_PER_PAGE) {
    const end = Math.min(start + PACKETS_PER_PAGE, packets.length);
    const last = end === packets.length;
    pages.push(
      page({
        packets: packets.slice(start, end),
        serial,
        sequence: pages.length,
        // The last page says where the sound really ends, trimming the padding.
        granule: last ? length + PRE_SKIP : end * TICKS_PER_FRAME,
        last,
      }),
    );
  }
  return Buffer.concat(pages);
}
