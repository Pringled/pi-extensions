"""Embeds made-up documents in batches and saves the vectors."""

import json
import random
import time

DOCS, BATCH, SIZE = 1200, 25, 8

vectors = []
while len(vectors) < DOCS:
    time.sleep(0.6)
    vectors += [[random.gauss(0, 1) for _ in range(SIZE)] for _ in range(BATCH)]
    print(f"embedded {len(vectors)}/{DOCS}", flush=True)
with open("embeddings.json", "w") as f:
    json.dump(vectors, f)
print("saved embeddings.json")
