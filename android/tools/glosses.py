"""Export app/glosses.py (the PC app's word lists) as JSON, so both apps share one source."""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "app"))
import glosses as g  # noqa: E402

pair = lambda d: {"|".join(k): v for k, v in d.items()}
with open(sys.argv[1], "w", encoding="utf-8") as f:
    json.dump({"particles": pair(g.PARTICLES), "auxiliaries": g.AUXILIARIES, "auxSurface": pair(g.AUX_SURFACE),
               "helpers": g.HELPERS, "words": pair(g.WORDS), "fixed": g.FIXED, "openers": g.OPENERS,
               "phrases": g.PHRASES, "counters": g.COUNTERS, "weekdays": g.WEEKDAYS, "quoting": sorted(g.QUOTING)},
              f, ensure_ascii=False)
