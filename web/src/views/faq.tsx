import type { ComponentChildren } from "preact";

/// One question about something the simulator shows or plays, and its short answer.
interface Entry {
  q: string;
  a: ComponentChildren;
}

const ENTRIES: Entry[] = [
  {
    q: "What is CNR, and how is it different from SNR?",
    a: (
      <>
        <p>
          CNR, the carrier-to-noise ratio, is measured on the radio signal before the receiver
          demodulates it, in the receiver's IF bandwidth: 11 kHz in narrow mode, 16 kHz in wide. It
          says how strong the signal is on the air. The CNR control sets it.
        </p>
        <p>
          SNR, the signal-to-noise ratio, is measured on the audio after demodulation. The SNR in
          the log and on the timeline is the modem's own estimate, taken from the pilot subcarriers
          of each burst it receives.
        </p>
        <p>
          With FM, SNR and CNR can differ significantly. Above the FM threshold, around 10 dB CNR,
          the SNR follows the CNR roughly dB for dB. Below the threshold the SNR collapses much
          faster than the CNR falls. That is why a few dB of CNR can be the difference between a
          clean link and none.
        </p>
      </>
    ),
  },
  {
    q: "Why do I hear crackling inside bursts when the CNR is low?",
    a: (
      <>
        <p>
          These are FM threshold clicks. The receiver's discriminator turns the carrier's phase into
          audio. While the carrier is well above the noise, noise only nudges the phase a little and
          comes out as a soft hiss. Near the FM threshold, around 10 dB CNR, the noise now and then
          swings the received signal all the way around zero. The phase then jumps by a full turn,
          and the discriminator puts out a sharp spike: one click.
        </p>
        <p>
          The clicks get much more frequent as the CNR falls, and the hiss turns to crackle. With
          fading, the CNR set is the mean: each fade briefly drops the signal below threshold, so
          clicks come in clusters even when the mean CNR is good. Each click spreads over the whole
          audio band, so it hits every subcarrier of the OFDM symbol it lands in, and the error
          correction has to repair it.
        </p>
      </>
    ),
  },
  {
    q: "Why is there a sharp pop at the end of each burst?",
    a: (
      <>
        <p>
          vardeFM simulates a squelch tail. When the transmitter unkeys, the carrier is gone at
          once, but the receiver's squelch takes a moment to notice and close. With no carrier, the
          receiver turns even faint noise into a loud hiss.
        </p>
        <p>
          When the squelch closes and the noise is suddenly cut off, the pop is heard. It sounds the
          same at any CNR, because it comes after the signal, not from it. The start of a burst has
          no such sound: the squelch stays closed until the carrier is up.
        </p>
      </>
    ),
  },
  {
    q: "What is the leader?",
    a: (
      <p>
        The leader is the start of every burst: a run of OFDM symbols filled with random values that
        carry no data. A radio needs a moment after it keys up before its transmitter is at full
        power and the far receiver's squelch has opened. Whatever is sent in that time may be lost,
        so the leader fills it, and the receiver ignores it. The <a href="#/ofdm">OFDM burst</a>{" "}
        view shows it collapsed by default.
      </p>
    ),
  },
  {
    q: "What are the preambles?",
    a: (
      <>
        <p>
          Two known symbols follow the leader. Each subcarrier completes a whole number of cycles
          over a symbol's body. Preamble A fills only the subcarriers that complete an even number,
          so each of them also completes a whole number in half the body. The sum of them therefore
          repeats after half a body: the body's second half is an exact copy of its first.
        </p>
        <p>
          The radios' filters and a slow fade change both halves alike, so they still match on
          arrival, apart from noise. The receiver can therefore find a burst before it knows
          anything about the channel: it compares the audio with itself half a body later, and a
          burst starts where the two halves match. The Schmidl-Cox detector does this, then confirms
          against preamble B; the matched-filter detector looks for the known shape of both
          preambles instead.
        </p>
        <p>
          Preamble B fills every subcarrier with known values. It pins down the timing and gives the
          receiver its first measurement of the channel, which it needs to read the header.
        </p>
      </>
    ),
  },
  {
    q: "What is a codeword?",
    a: (
      <>
        <p>
          A codeword is the unit of error correction. The payload is cut into pieces, each piece
          gets a CRC-32, and an LDPC code adds check bits until every codeword is 2400 bits long.
          How many of those bits are data and CRC depends on the speed level's code rate: half at
          rate 1/2, five sixths at rate 5/6. A faster level packs a codeword into fewer symbols.
        </p>
        <p>
          The receiver decodes each codeword and checks its CRC, so one burst can deliver some
          codewords and lose others. The header says how many codewords the burst carries.
        </p>
      </>
    ),
  },
];

/// Short answers about what the simulator shows and plays.
export function Faq() {
  return (
    <div class="faq">
      {ENTRIES.map((e) => (
        <section key={e.q}>
          <h2>{e.q}</h2>
          {e.a}
        </section>
      ))}
    </div>
  );
}
