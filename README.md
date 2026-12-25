# Siren Signal Robot

A tabletop traffic-signal robot that hears ambulance and fire truck sirens with four microphones, works out which roads they are on, and gives them a green light in turn. It runs offline on a microcontroller. The simulator runs the same detection algorithm in your browser, on simulated sound.

**Try it:** [yashwanthgowdanm.github.io/siren-signal-robot](https://yashwanthgowdanm.github.io/siren-signal-robot/) &nbsp;·&nbsp; **Watch it:** [media/demo.mp4](media/demo.mp4)

> Simulation and tabletop model only. Never connect it to a real traffic signal.

## Run your own copy

There is nothing to build or install. Download this repository and double-click `index.html`.

To host it yourself, fork it, then open **Settings → Pages**, choose **Deploy from a branch**, and pick `main` and `/ (root)`.

## What visitors can change

- An ambulance, a fire truck or nothing on each of the four roads, and how far apart they set off
- Distance, speed, siren type and loudness, and who goes first: the first one heard or the loudest
- Traffic noise, number of cars, a car horn, a reversing truck, a jackhammer, building echoes
- Which detector runs: this version, the original paper's method, or none
- Thresholds and timing, and an unplugged microphone

## How it decides

Every 16 ms it transforms the last 32 ms of sound from each microphone, then asks four questions:

1. **Is there a clear tone?** The strongest frequency from 500 to 1800 Hz must stand 6 dB above that frequency's own background level.
2. **Does the pitch move?** It must travel at least 130 Hz within 0.64 s. Horns and beepers stay put.
3. **Does it move smoothly?** Random noise jumps about. Sirens glide.
4. **Where is it?** The tone reaches each microphone at a slightly different time. The two opposite pairs give a compass bearing.

It asks these questions for each road separately, so it can follow several sirens at once.

Then the controller changes the lights in a safe order: yellow, all red, green for the vehicle's road. It returns to normal when the siren stops or has gone past. If a microphone fails, every road gets flashing red.

**Several at once.** Roads join a queue. The first one heard goes first. If the opposite road is waiting too, both go together, because their paths do not cross. Everyone else waits at red. The robot does not change its mind half-way, but if others are waiting, a turn ends after 30 s.

## Simulated results

| | This version | Original paper's method |
|---|---|---|
| False triggers in 1 hour of traffic noise | 0 | 1,803 |
| False triggers in 1 hour with a car horn | 0 | 1,385 |
| False triggers in 1 hour with a reversing beeper | 0 | 5,325 |
| Knows which road | 240 of 240 runs | Cannot tell |
| Average ambulance delay over 300 m (timed lights: 15.8 s) | 4.9 s | 48.7 s |

Detection takes about 0.4 to 0.55 s after the sound arrives (median, by siren type and noise). Bearing error is about 1 to 2 degrees (median).

### Several emergency vehicles at once

Ambulances and fire trucks mixed, 0 to 5 s apart, 40 runs per row.

| | Heard over 60 m away | Average delay: timed lights → robot | Last vehicle's delay: timed lights → robot | Entered on red: timed lights → robot |
|---|---|---|---|---|
| Two, opposite roads | 80 of 80 | 13.6 → 4.1 s | 15.7 → 4.8 s | 22 → 2 |
| Two, crossing roads | 80 of 80 | 16.0 → 13.9 s | 20.2 → 24.5 s | 21 → 0 |
| Three roads | 118 of 120 | 16.7 → 14.3 s | 22.1 → 28.5 s | 31 → 1 |
| All four roads | 159 of 160 | 17.3 → 17.3 s | 23.7 → 32.9 s | 36 → 9 |

With crossing roads, someone has to wait, so **the robot does not make four vehicles faster**. The last one waits longer than with timed lights. What improves is order: far fewer have to enter on a red light. In 6 of these 160 runs, the robot also gave a green to a road with no emergency vehicle coming.

These are **simulation** results with idealised sirens and noise. Real streets are harder. The paper's method had to be adapted to run live: it is normalised by the loudest value so far, and its single light is placed on the south road. That is why its delay is so long. See [docs/REVIEW.md](docs/REVIEW.md).

Run `node tests/benchmark.js` to reproduce every number.

## What is in here

| Path | What it is |
|---|---|
| `index.html`, `css/`, `js/` | The simulator |
| `js/core.js` | Detector and signal controller (JavaScript) |
| `js/world.js` | Simulated street, vehicles and sound |
| `firmware/siren_signal_robot/` | Robot code for Teensy 4.1, with the same core in C++ |
| `hardware/BUILD.md` | Parts, wiring, assembly and first tests |
| `docs/REVIEW.md` | What changed from the paper, and why |
| `tests/` | `node tests/run.js` runs 28 checks, including C++ against JavaScript |

## Known limits

- **A phone playing a siren fools it.** So would a car alarm that sweeps in pitch. Real systems add a second confirmation, such as a coded radio signal.
- **Two identical sirens in step on crossing roads can blend into one.** One road may then go unheard until they drift apart or one gets closer.
- It follows one siren per road. Two vehicles in a row on the same road were not tested.
- It cannot tell an ambulance from a fire truck, and it does not rank them.
- There is no pedestrian phase.
- Steady two-tone (hi-lo) sirens were not tested.
- The firmware compiles and its core is tested, but it has not yet run on a physical board.

## Credits

Based on "Autonomous Acoustic Emergency Vehicle Preemption System using Deterministic Spectral Analysis" by Yashwanth Gowda. Uses [three.js](https://threejs.org) (MIT) and the [Overpass](https://overpassfont.org) typeface (OFL). Code: MIT licence.
