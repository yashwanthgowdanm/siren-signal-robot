/* Reads frames written by tests/run.js (4 x 128 float32) and prints the C++ core's decisions. */
#include <stdio.h>
#include <stdlib.h>
#include "../firmware/siren_signal_robot/SirenCore.h"
int main(int argc, char **argv) {
  if (argc < 3) return 2;
  siren::Config c; c.fs = atof(argv[2]);
  static siren::Detector d(c); static siren::Controller k;
  FILE *f = fopen(argv[1], "rb"); if (!f) return 1;
  float b[4][siren::HOP]; const float *ch[4] = {b[0], b[1], b[2], b[3]};
  while (fread(b, sizeof b, 1, f) == 1) {
    const siren::Result &r = d.process(ch); k.update(siren::HOP / c.fs, r);
    printf("%d %d %.3f %d %d%d%d%d %d%d%d%d\n", r.siren, r.approach, r.bearing, (int)k.mode, k.heads[0], k.heads[1], k.heads[2], k.heads[3], r.road[0].on, r.road[1].on, r.road[2].on, r.road[3].on);
  }
  return 0;
}
