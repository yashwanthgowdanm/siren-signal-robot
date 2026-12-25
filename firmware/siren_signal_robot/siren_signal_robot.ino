/* Siren Signal Robot for Teensy 4.1 (Arduino IDE + Teensyduino, no extra libraries).
 *
 * TABLETOP MODEL ONLY. Never connect this to a real traffic signal.
 *
 * Four I2S MEMS microphones (INMP441, ICS-43434 or SPH0645) on two data lines, sampled together:
 *   BCLK 21, LRCLK 20
 *   data pin 8: north mic (L/R pin to GND)  and east mic (L/R pin to 3.3 V)
 *   data pin 6: south mic (L/R pin to GND)  and west mic (L/R pin to 3.3 V)
 * Twelve signal LEDs, each through 1 kOhm to GND. Servo: 270 degree type on its own 5 V supply.
 */
#include <Audio.h>
#include <Servo.h>
#include "SirenCore.h"

//                              north         east          south         west
static const uint8_t LED[4][3] = {{2, 3, 4}, {5, 7, 9}, {10, 11, 12}, {24, 25, 26}};  // red, yellow, green
static const uint8_t PIN_SERVO = 28, PIN_BUTTON = 29;   // button to GND: pause preemption
static const int DECIM = 5, TAPS = 45;

AudioInputI2SQuad mics;
AudioRecordQueue queue[4];
AudioConnection c0(mics, 0, queue[0], 0), c1(mics, 1, queue[1], 0), c2(mics, 2, queue[2], 0), c3(mics, 3, queue[3], 0);
Servo head;

static siren::Config makeConfig() { siren::Config c; c.fs = AUDIO_SAMPLE_RATE_EXACT / DECIM; return c; }
static siren::Detector detector(makeConfig());
static siren::Controller controller;

/* 44.1 kHz -> 8.8 kHz: windowed-sinc low-pass at 3.6 kHz, keeping every fifth sample. */
static float fir[TAPS], line[4][TAPS]; static int linePos = 0, phase = 0;
static float hop[4][siren::HOP]; static int hopN = 0;
static float servoPos = 135;

static void makeFilter() {
  float sum = 0, fc = 3600.0f / AUDIO_SAMPLE_RATE_EXACT;
  for (int i = 0; i < TAPS; i++) {
    float x = i - (TAPS - 1) / 2.0f, s = x == 0 ? 2 * fc : sinf(2 * siren::PI_F * fc * x) / (siren::PI_F * x);
    fir[i] = s * (0.54f - 0.46f * cosf(2 * siren::PI_F * i / (TAPS - 1))); sum += fir[i];
  }
  for (int i = 0; i < TAPS; i++) fir[i] /= sum;
}

static void showLights() {
  bool blink = (millis() / 500) & 1, fault = controller.mode == siren::FAULT;
  for (int a = 0; a < 4; a++) for (int c = 0; c < 3; c++) {
    bool on = controller.heads[a] == c;             // RED = 0, YELLOW = 1, GREEN = 2
    if (fault && c == 0 && controller.heads[a] == siren::RED) on = blink;
    digitalWriteFast(LED[a][c], on);
  }
}

/* Turn the head toward the target. N, E, S, W sit at 0, 90, 180, 270 degrees of servo travel. */
static void moveHead(float dt) {
  float goal = controller.mode == siren::PREEMPT ? controller.target * 90.0f : 135.0f, step = 180 * dt;
  servoPos += goal > servoPos + step ? step : goal < servoPos - step ? -step : goal - servoPos;
  head.writeMicroseconds(500 + (int)(servoPos * 2000 / 270));
}

/* Hardware watchdog: if the loop stops for 2 seconds the board restarts, and restarts in all red. */
static void watchdogStart() { CCM_CCGR3 |= CCM_CCGR3_WDOG1(3); WDOG1_WCR = WDOG_WCR_WT(3) | WDOG_WCR_SRS | WDOG_WCR_WDA | WDOG_WCR_WDE; }
static void watchdogFeed() { __disable_irq(); WDOG1_WSR = 0x5555; WDOG1_WSR = 0xAAAA; __enable_irq(); }

static void frame() {
  static uint32_t n = 0;
  const float *ch[4] = {hop[0], hop[1], hop[2], hop[3]};
  siren::Result r = detector.process(ch);
  if (digitalRead(PIN_BUTTON) == LOW) { r.siren = false; for (auto &x : r.road) x.on = false; }
  const float dt = siren::HOP / detector.cfg.fs;
  controller.update(dt, r); showLights(); moveHead(dt); watchdogFeed();
  if (++n % 7 == 0)   // ten lines a second, readable in the Serial Plotter
    Serial.printf("siren:%d,fault:%d,freq:%.0f,ratio:%.1f,span:%.0f,bearing:%.0f,quality:%.2f,trend:%.1f,mode:%d,target:%d,roads:%d%d%d%d\n",
                  r.siren, r.fault, r.freq, r.ratio, r.span, r.bearing, r.quality, r.trend, controller.mode, controller.target, r.road[0].on, r.road[1].on, r.road[2].on, r.road[3].on);
}

void setup() {
  for (auto &a : LED) for (uint8_t p : a) { pinMode(p, OUTPUT); digitalWriteFast(p, LOW); }
  for (auto &a : LED) digitalWriteFast(a[0], HIGH);          // all red while starting
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  Serial.begin(115200); makeFilter();
  head.attach(PIN_SERVO, 500, 2500); head.writeMicroseconds(1500);
  AudioMemory(60);
  for (auto &q : queue) q.begin();
  delay(2000); watchdogStart();
}

void loop() {
  if (!(queue[0].available() && queue[1].available() && queue[2].available() && queue[3].available())) return;
  int16_t *b[4]; for (int m = 0; m < 4; m++) b[m] = queue[m].readBuffer();
  for (int i = 0; i < AUDIO_BLOCK_SAMPLES; i++) {
    for (int m = 0; m < 4; m++) line[m][linePos] = b[m][i] / 32768.0f;
    linePos = (linePos + 1) % TAPS;
    if (++phase < DECIM) continue;
    phase = 0;
    for (int m = 0; m < 4; m++) { float s = 0; int p = linePos; for (int k = 0; k < TAPS; k++) { s += fir[k] * line[m][p]; if (++p == TAPS) p = 0; } hop[m][hopN] = s; }
    if (++hopN == siren::HOP) { hopN = 0; frame(); }
  }
  for (auto &q : queue) q.freeBuffer();
}
