import type { CaptureOptions, ToCapture } from "../messages";
import { Capture } from "./capture";

// The AudioWorklet global scope. TypeScript has no lib for it, and its DOM lib
// does not declare these names.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new (options: { processorOptions: CaptureOptions }) => AudioWorkletProcessor,
): void;

class CaptureProcessor extends AudioWorkletProcessor {
  private readonly capture: Capture;
  private out: MessagePort | undefined;

  constructor(options: { processorOptions: CaptureOptions }) {
    super();
    const { chunkFrames, channel } = options.processorOptions;
    this.capture = new Capture(chunkFrames, channel);
    this.port.onmessage = (e: MessageEvent<ToCapture>) => {
      if (e.data.kind === "port") this.out = e.data.port;
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    // The block length is 128 frames today; reading it from the output keeps the
    // count right if a browser changes it, and an unconnected input has no channels.
    const frames = outputs[0]?.[0]?.length ?? inputs[0]?.[0]?.length ?? 128;
    for (const chunk of this.capture.push(inputs[0] ?? [], frames)) {
      this.out?.postMessage(chunk, [chunk.buffer]);
    }
    return true;
  }
}

registerProcessor("fornborg-capture", CaptureProcessor);
