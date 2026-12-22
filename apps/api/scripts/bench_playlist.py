"""How long signing a film's playlist takes on this machine: before and after (fork).

Reads nothing from storage or the database, changes nothing, and prints only
times. It can measure a server that doesn't have the change yet: send it
services/presign_batch.py and this, one after the other, on standard input to
`python -` in the API container (see the pull request).
"""
import time

SEGMENTS = 3000  # 100 minutes at two seconds


def main() -> None:
    try:
        derive = globals()["derive_get_urls"]  # sent along with this
    except KeyError:
        from apps.api.services.presign_batch import derive_get_urls as derive
    from apps.api.config import settings
    from apps.api.services.s3_service import generate_presigned_get_url

    keys = [f"hls/measure/only/0/seg_{i:03d}.m4s" for i in range(SEGMENTS)]
    generate_presigned_get_url(keys[0], expires_in=60)  # the client is made once, not measured
    for run in range(1, 4):
        t0 = time.perf_counter()
        for k in keys:
            generate_presigned_get_url(k, expires_in=60)
        t1 = time.perf_counter()
        first = generate_presigned_get_url(keys[0], expires_in=60)
        urls = derive(first, keys[0], keys, settings.s3_secret_key)
        t2 = time.perf_counter()
        same = urls is not None and urls[0] == first
        print(f"run {run}: {SEGMENTS} links  before {(t1 - t0) * 1000:.0f} ms  after {(t2 - t1) * 1000:.0f} ms  "
              f"{'signatures match' if same else 'NOT DERIVED: this server would go on signing one by one'}")


if __name__ == "__main__":
    main()
