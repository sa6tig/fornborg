/// <reference types="vite/client" />
// `?worker&url` as in `player.ts`: dev serves the worklet as a module, the build bundles it.
import { chunkFrames } from "./capture";
import workletUrl from "./capture-worklet.ts?worker&url";
import { MONITOR_CHUNK_S, type CaptureOptions, type ToCapture } from "../messages";

/// An audio input the browser offers. `label` is empty until the page has been
/// granted the microphone once.
export type InputDevice = { deviceId: string; label: string };

/// A running capture. `inputHz`: the context's rate, at which the chunks arrive;
/// `channels`: how many the device gives, if the browser says.
export type Input = { inputHz: number; channels: number | undefined; close: () => void };

/// The audio inputs the browser offers now.
export async function listInputs(): Promise<InputDevice[]> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all
    .filter((d) => d.kind === "audioinput")
    .map((d) => ({ deviceId: d.deviceId, label: d.label }));
}

/// Asks for the microphone once and lists the inputs, which then carry their names.
/// Throws if the user refuses.
export async function grantInputs(): Promise<InputDevice[]> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  for (const t of stream.getTracks()) t.stop();
  return listInputs();
}

/// Starts capturing `channel` (0 the first) of input `deviceId`, or of the default input
/// if it is undefined, and posts its audio in chunks of `MONITOR_CHUNK_S` on `port`, as
/// `ToCapture` describes. Call it from a click handler, with no await before it: it makes
/// and resumes its `AudioContext` before its first await, while the click still counts
/// as a user gesture. Throws if the device is refused, has no such channel, or the
/// context does not start.
export async function openInput(
  deviceId: string | undefined,
  channel: number,
  port: MessagePort,
): Promise<Input> {
  // Made before the permission prompt: a prompt that outlasts the click's user
  // activation would leave a context made after it suspended, and its resume() may
  // never settle. No forced rate: Firefox refuses a microphone source in a context at
  // any rate but its own. The context runs at the browser's output rate, the browser
  // resamples the input to it, and the monitor resamples that to 48 kHz.
  const ctx = new AudioContext();
  const resumed = ctx.resume();
  // The browser's voice processing would distort the modem's audio and its levels.
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId === undefined ? undefined : { exact: deviceId },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
      },
    });
  } catch (err) {
    void ctx.close();
    throw err;
  }
  const stop = () => {
    for (const t of stream.getTracks()) t.stop();
  };
  const channels = stream.getAudioTracks()[0]?.getSettings().channelCount;
  if (channels !== undefined && channel >= channels) {
    stop();
    void ctx.close();
    throw new Error(`the input has ${channels} channel(s); channel ${channel + 1} was asked for`);
  }
  try {
    await ctx.audioWorklet.addModule(workletUrl);
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "fornborg-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      // Discrete and two wide, so a mono input stays in channel 0 rather than being
      // copied into both.
      channelCount: 2,
      channelCountMode: "explicit",
      channelInterpretation: "discrete",
      processorOptions: {
        channel,
        chunkFrames: chunkFrames(ctx.sampleRate, MONITOR_CHUNK_S),
      } satisfies CaptureOptions,
    });
    node.port.postMessage({ kind: "port", port } satisfies ToCapture, [port]);
    source.connect(node);
    // The node outputs silence. Connected to the destination so that every browser
    // runs it; one with no path to the speakers may not.
    node.connect(ctx.destination);
    await resumed;
    if (ctx.state !== "running") throw new Error(`the audio context is ${ctx.state}`);
    return {
      inputHz: ctx.sampleRate,
      channels,
      close: () => {
        source.disconnect();
        node.disconnect();
        stop();
        void ctx.close();
      },
    };
  } catch (err) {
    stop();
    void ctx.close();
    throw err;
  }
}
