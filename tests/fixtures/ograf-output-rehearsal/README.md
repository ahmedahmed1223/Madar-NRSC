# Synthetic receiver rehearsal (not connected to a station)

Use only the fixture in this directory. Do not point this test at a station,
a real broadcast feed, or an uploaded graphics file.

Build the pinned upstream Studio smoke worker as described in
`.github/workflows/ograf-certification-smoke.yml`. In the resulting
worker directory, feed `arabic-two-items.ogs` to `node run.mjs` on stdin. Save
its JSON receipt outside the checkout. The runner accepts the exact fixture and
the pinned renderer module only; it rejects any replacement. Use Chromium on
a computer with Arabic font support. From the Madar checkout:

```sh
MADAR_CHROME_BIN=/path/to/chromium node tests/fixtures/ograf-output-rehearsal/run.mjs \
  /scratch/receipt.json /scratch/receiver-frames
```

Setting `MADAR_QA_UNSAFE_BASELINE=1` should fail the before-Take visual assertion.
The normal run tests a hidden first stage; a second stage without affecting the
currently visible item; fresh-instance Take without the old optional text;
Clear while Stop is pending and after it fails; and re-staging without taking.
The test is offline and evaluates visible pixels, not only renderer status.
This proves the laboratory receiver wrapper, not the station CG bridge,
hardware output, or production operation.

The run also stalls and then fails a third item's load. A Take explicitly
targeting that third item is refused while loading and after failure without
calling its renderer, changing the signal, or falling back to the already
staged second item. A separate Take for the second item still succeeds.
