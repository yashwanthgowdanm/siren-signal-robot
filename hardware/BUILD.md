# Build the robot

A tabletop four-way signal, about 20 cm tall, with a head that turns toward the siren.

## Parts

| Qty | Part | Notes |
|---|---|---|
| 1 | Teensy 4.1 | Reads four microphones at exactly the same moment, which direction finding needs |
| 4 | I2S MEMS microphone board | INMP441 or ICS-43434. The paper's SPH0645 uses the same wiring |
| 4 each | Red, yellow and green 5 mm LEDs | |
| 12 | 1 kΩ resistors | One per LED |
| 1 | 270° hobby servo | A 180° servo cannot reach the west position |
| 1 | 5 V supply, 2 A | For the servo only |
| 1 | 470 µF capacitor, 10 V or more | Across the servo supply |
| 1 | Push button | Pauses preemption while held |
| 1 | 0.1 µF capacitor per microphone | Only if the board has none |
| | Perfboard, wire, foam, enclosure | |

## Microphone wiring

| Microphone | Data pin | L/R (SEL) pin |
|---|---|---|
| North | 8 | GND |
| East | 8 | 3.3 V |
| South | 6 | GND |
| West | 6 | 3.3 V |

All four share **BCLK (SCK) to pin 21** and **LRCLK (WS) to pin 20**, plus 3.3 V and GND.

Place them on a circle so that **opposite sound holes are 8 cm apart**: north to south, and east to west. Keep it accurate to 1 mm. Above about 9.5 cm, high tones give a wrong direction. If you change the spacing, change `micSpacing` in `SirenCore.h`.

Keep the clock wires under 15 cm. Mount the ring on foam, away from the servo.

## Lights, servo and button

| Head facing | Red | Yellow | Green |
|---|---|---|---|
| North | 2 | 3 | 4 |
| East | 5 | 7 | 9 |
| South | 10 | 11 | 12 |
| West | 24 | 25 | 26 |

- Each pin goes through a 1 kΩ resistor to the LED's long leg. The short leg goes to GND.
- Servo signal goes to pin 28. Servo power comes from its own 5 V supply, with that supply's ground joined to the Teensy's ground.
- The button goes between pin 29 and GND.
- **Teensy pins accept 3.3 V only.** Never connect 5 V to one.

## Load the code

1. Install the Arduino IDE and add Teensy support from pjrc.com.
2. Open `firmware/siren_signal_robot/siren_signal_robot.ino`. Keep `SirenCore.h` beside it.
3. Choose **Teensy 4.1** as the board and **Serial** as the USB type, then upload.

## First tests, in this order

1. **Lights.** All red for about 2 seconds, then a normal cycle.
2. **Microphones.** Open the Serial Monitor. `fault` should be 0. Disconnect one microphone's data wire: the lights should flash red.
3. **Direction.** Play a siren from a phone 1 to 2 m to the north. `bearing` should be near 0 or 360, then about 90 from the east. If it is mirrored, two microphones are swapped.
4. **Rejection.** Play a steady 1000 Hz tone, then music. `siren` should stay 0 for the tone. Music may sometimes trigger it, so note which pieces do.
5. **Two sirens.** Play different sirens from two phones on crossing sides. `roads` shows north, east, south and west as 1 or 0. Two should be on, and one road should wait.
6. **Tuning.** If it misses sirens, lower `toneRatio` to 3. If it triggers too easily, raise `minSpan`.

Keep phone volume low near your ears, because siren sounds are tiring and can be harmful.

The code compiles for this board, but these steps have not yet been run on real hardware. Expect some adjustment.
