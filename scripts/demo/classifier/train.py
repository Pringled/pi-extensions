"""Trains a logistic regression classifier on 2D points and reports its accuracy on a held-out test set."""

import math
import random

random.seed(0)


def make_data(n):
    # A point is positive when it lies inside a circle around the origin, with a few labels flipped as noise
    points = []
    for _ in range(n):
        x, y = random.uniform(-1, 1), random.uniform(-1, 1)
        label = 1.0 if x * x + y * y < 0.5 else 0.0
        if random.random() < 0.02:
            label = 1.0 - label
        points.append(((x, y), label))
    return points


train, test = make_data(20000), make_data(5000)
EPOCHS, LR = 20, 0.01


def features(point):
    x, y = point
    return [1.0, x, y]


w = [0.0] * len(features((0.0, 0.0)))
# Adam's running averages of the gradient and its square
m, v = [0.0] * len(w), [0.0] * len(w)


def predict(point):
    z = sum(a * b for a, b in zip(features(point), w))
    return 1 / (1 + math.exp(-max(-30.0, min(30.0, z))))


def accuracy(data):
    return sum((predict(p) > 0.5) == (t > 0.5) for p, t in data) / len(data)


for epoch in range(1, EPOCHS + 1):
    grad = [0.0] * len(w)
    for p, t in train:
        err = predict(p) - t
        for i, f in enumerate(features(p)):
            grad[i] += err * f / len(train)
    for i, g in enumerate(grad):
        m[i] = 0.9 * m[i] + 0.1 * g
        v[i] = 0.999 * v[i] + 0.001 * g * g
        w[i] -= LR * (m[i] / (1 - 0.9**epoch)) / (math.sqrt(v[i] / (1 - 0.999**epoch)) + 1e-8)
    print(f"epoch {epoch:2}/{EPOCHS}  train accuracy {accuracy(train):.1%}", flush=True)

print(f"test accuracy {accuracy(test):.1%}")
