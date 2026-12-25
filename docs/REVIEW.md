# From the paper to this version

The idea holds up: a siren can be picked out with plain, explainable signal processing, without AI or a network. Several details needed changing before it could work live. Numbers come from `tests/benchmark.js`.

## Corrections to make in the paper

**1. "0 false positives" does not match Figure 1.** The blue line crosses the 0.65 threshold many times between 0 and 2 s, before the siren starts. In 200 repeats of the published experiment, about 13% of noise-only frames were over the threshold, and every run had at least one.

**2. "16 ms latency" is one frame, not a decision.** The paper also requires more than 10 consecutive frames. Eleven frames at 16 ms each is at least 176 ms. With that rule, the median in 200 repeats was 352 ms.

**3. The threshold needs the future.** Energy is divided by the maximum of the whole recording, which a live system does not have.

**4. The siren is a yelp, not a wail.** Equation (1) sweeps 4.5 times a second. A wail takes several seconds per sweep, so the published test never covered one.

**5. The "rhythmic check" is mentioned but never defined.** Without it, anything loud from 600 to 1500 Hz counts as a siren.

**6. α = 0.3 is not derived from 1000 ft.** Equation (3) gives a relation, but no reference level or distance is stated. Either derive α or describe the result as "at −5.5 dB SNR".

**7. Switching "immediately" to green is unsafe.** Crossing traffic needs a yellow and an all-red period first.

**8. Section numbers.** "IV" is used four times.

## What was upgraded

| Paper | This version |
|---|---|
| Loudness in a band | Tracks one tone and checks that it glides |
| Threshold set from the whole recording | Background level learned live for each frequency |
| One microphone | Four, giving a compass bearing (planned as future work) |
| Red straight to emergency green | Yellow, all red, then green for one road |
| One siren assumed | One listener per road, and a queue for several sirens |
| Returns when the siren fades | Also returns when it has passed |
| Nothing on failure | Flashing red if a microphone fails |
| Siren added to white noise | Distance, air loss, travel time, Doppler shift, echoes, horns, cars |
| MATLAB only | Browser simulator, firmware, automatic tests |

**Doppler:** the paper suggests using it to tell approaching from leaving. That needs the siren's exact original pitch, which varies between vehicles. This version uses loudness over time and the change of side instead. Doppler is still simulated.

## Trade-off

Detection takes about half a second because hearing a pitch glide takes time. At 18 m/s an ambulance covers about 9 m in that time, which is small beside the 5 s needed to clear the junction.

## Several sirens at once

The single-tone tracker would jump between overlapping sirens. Now every clear tone is assigned to the road its direction points to, and each road runs its own siren test.

Three problems appeared in testing and were fixed:

- **Directly overhead.** Sound from below briefly points at a crossing road. The apparent microphone spacing shrinks at steep angles, so those readings are rejected.
- **Driving away.** A departing vehicle sounds like a new one on the opposite road. That road is now locked unless its siren keeps getting louder.
- **Weak harmonics.** A frame that catches only a harmonic looked like a drop in loudness. The robot now follows the loudness envelope.

In a separate set of 48 hard runs, these cut false greens from 27 runs to 3. The two counts used slightly different definitions, so treat them as a guide.

## Assumptions in the simulation

- Emergency vehicles slow down at red lights, enter when clear, and give way to each other. That is why none meet in the junction, with or without the robot.
- The fire truck's siren (500 to 1200 Hz, 3.3 s sweep) is an illustration, not a specific model.
- Siren 120 dB at 3 m, traffic 75 dB at the robot. Both can be changed.
- Sound falls 6 dB per doubling of distance, plus 5 dB per km in air.
- Echoes are two single reflections. Real streets have many.
- Traffic noise is synthetic. Recorded street sound is the most useful next test.
- Sound rings on screen are drawn slower than real sound so they can be seen.
