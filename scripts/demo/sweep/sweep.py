"""Tries learning rates, batch sizes, dropout and weight decay on a small simulated model and prints every run's loss."""

import itertools
import math
import random

random.seed(3)
runs = itertools.product([0.0003, 0.001, 0.003, 0.01, 0.03], [16, 32, 64, 128], [0.0, 0.1, 0.2], [0.0, 0.01, 0.05, 0.1])
for i, (lr, batch, dropout, decay) in enumerate(runs, 1):
    loss = 0.31 + 0.12 * abs(math.log10(lr / 0.003)) + 0.02 * abs(math.log2(batch / 64)) + 0.3 * abs(dropout - 0.1) + 0.2 * abs(decay - 0.01)
    print(f"run {i:03}  lr {lr:<6}  batch {batch:<3}  dropout {dropout}  decay {decay:<4}  val loss {loss + random.gauss(0, 0.012):.4f}")
