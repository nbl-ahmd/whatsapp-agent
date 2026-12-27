import wrtc from "@roamhq/wrtc";
import { toMono16k } from "./audio.js";

const { RTCPeerConnection, nonstandard } = wrtc;
const GATHER_MS = 3_000;
const LOST_MS = 10_000;

/**
 * Our end of one WebRTC call. The caller's side offers and we answer.
 *
 * Meta's offers are "ICE-lite" with a public address: Meta waits and we send the
 * first packets. So this needs outbound UDP only, not an open inbound port.
 */
export async function answerCall({ sdp, onAudio, onLost }) {
  const connection = new RTCPeerConnection();
  const source = new nonstandard.RTCAudioSource();
  const voice = source.createTrack();
  let incoming = null;
  let sink = null;
  let lostTimer = null;
  let closed = false;

  const connected = Promise.withResolvers();
  connected.promise.catch(() => {});

  connection.ontrack = ({ track }) => {
    if (track.kind !== "audio" || sink) return;
    incoming = track;
    sink = new nonstandard.RTCAudioSink(track);
    sink.ondata = (data) => onAudio(toMono16k(data));
  };

  connection.onconnectionstatechange = () => {
    if (closed) return;
    clearTimeout(lostTimer);
    const state = connection.connectionState;
    if (state === "connected") connected.resolve();
    if (state === "disconnected") lostTimer = setTimeout(onLost, LOST_MS);
    if (state === "failed") {
      connected.reject(new Error("The call could not connect"));
      onLost();
    }
  };

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(lostTimer);
    connected.reject(new Error("The call ended"));
    sink?.stop();
    voice.stop();
    incoming?.stop();
    connection.close();
  }

  try {
    await connection.setRemoteDescription({ type: "offer", sdp });
    connection.addTrack(voice);
    await connection.setLocalDescription(await connection.createAnswer());
    await gathered(connection);
  } catch (error) {
    close();
    throw error;
  }

  return {
    // Complete, because Meta takes no late additions to the answer.
    sdp: connection.localDescription.sdp,
    connected: connected.promise,
    play(samples, sampleRate) {
      if (closed) return;
      source.onData({
        samples,
        sampleRate,
        bitsPerSample: 16,
        channelCount: 1,
        numberOfFrames: samples.length,
      });
    },
    close,
  };
}

function gathered(connection) {
  if (connection.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, GATHER_MS);
    connection.onicegatheringstatechange = () => {
      if (connection.iceGatheringState !== "complete") return;
      clearTimeout(timer);
      resolve();
    };
  });
}
