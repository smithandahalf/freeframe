"""What each editorial workspace's data costs on this server (fork).

Runs the real endpoints' functions for the film with the longest cut, in a
session the database keeps read-only, and prints times, query counts and
sizes: no names, no shot IDs, no text from the film. Can be sent to a running
API container on standard input (`python -`), so it can measure a server
that doesn't have a change yet.

    total    everything below, as one request makes it
    db       waiting for Postgres, including the rows travelling here
    decode   JSON columns turned into Python
    work     the rest: shots rebuilt, opticals, matching, and so on
    encode   the answer turned into JSON
"""
import cProfile
import gzip
import json
import pstats
import sys
import time


def main(bind=None) -> None:
    from fastapi import BackgroundTasks
    from fastapi.encoders import jsonable_encoder
    from sqlalchemy import Text, cast, create_engine, event, func
    from sqlalchemy.orm import sessionmaker

    from apps.api.config import settings
    from apps.api.database import pin_psycopg2_driver
    from apps.api.models.editorial import EditImport, EditImportSnapshot
    from apps.api.models.project import ProjectMember
    from apps.api.models.asset import Asset
    from apps.api.models.user import User
    from apps.api.routers import adr, assets, continuity, editorial, vfx_deliveries
    try:
        from apps.api.routers import transcripts
    except ImportError:
        transcripts = None

    spent = {"db": 0.0, "queries": 0, "decode": 0.0, "bytes": 0}

    def decode(raw):
        t = time.perf_counter()
        out = json.loads(raw)
        spent["decode"] += time.perf_counter() - t
        spent["bytes"] += len(raw)
        return out

    # `bind`: the tests' own connection. A server's is its own, read-only.
    engine = bind if bind is not None else create_engine(pin_psycopg2_driver(settings.database_url), json_deserializer=decode,
                                                                  connect_args={"options": "-c default_transaction_read_only=on"})

    @event.listens_for(engine, "before_cursor_execute")
    def before(conn, cur, sql, params, context, many):
        context._t0 = time.perf_counter()

    @event.listens_for(engine, "after_cursor_execute")
    def after(conn, cur, sql, params, context, many):
        spent["db"] += time.perf_counter() - context._t0
        spent["queries"] += 1

    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine,
                           **({"join_transaction_mode": "create_savepoint"} if bind is not None else {}))
    db = Session()
    asset_id, project_id = (
        db.query(EditImport.asset_id, EditImport.project_id).join(Asset, Asset.id == EditImport.asset_id)
        .filter(Asset.deleted_at.is_(None))
        .order_by(func.jsonb_array_length(EditImport.picture).desc()).first()
    )
    member = db.query(ProjectMember.user_id).filter(ProjectMember.project_id == project_id).first()
    cuts = db.query(EditImportSnapshot.id).filter(EditImportSnapshot.asset_id == asset_id).order_by(
        EditImportSnapshot.created_at).all()
    size = db.query(func.jsonb_array_length(EditImport.picture), func.jsonb_array_length(EditImport.opticals),
                    func.jsonb_array_length(EditImport.shots)).filter(EditImport.asset_id == asset_id).first()
    stored = [sum(int(x or 0) for x in r) // 1024 for r in db.query(
        func.length(cast(EditImportSnapshot.picture, Text)),
        func.length(cast(EditImportSnapshot.opticals, Text)),
        func.length(cast(EditImportSnapshot.uses, Text)),
        func.length(cast(EditImportSnapshot.shots, Text)),
    ).filter(EditImportSnapshot.asset_id == asset_id).all()]
    version = editorial._latest_version_id(db, asset_id)
    db.close()
    print(f"film: {size[0]} picture clips, {size[1]} opticals, {size[2]} labels; {len(cuts)} cuts kept, KB each: {stored}")

    try:
        from apps.api.services import cut_cache
    except ImportError:  # a server without it
        cut_cache = None
    print("keeps results between requests: " + ("yes" if cut_cache else "no"))

    def run(name, fn, profile=False):
        if cut_cache:  # `first` is the first opening after a restart
            cut_cache.clear()
        best = None
        first = None
        for i in range(3):
            s = Session()
            user = s.get(User, member[0])
            s.commit()
            for k in spent:
                spent[k] = 0
            t0 = time.perf_counter()
            try:
                body = fn(s, user)
            except Exception as e:  # noqa: BLE001
                s.close()
                print(f"{name:<22} -  {type(e).__name__}")
                return
            t1 = time.perf_counter()
            if hasattr(body, "body"):  # already written out as JSON
                text = body.body
            else:
                text = json.dumps(jsonable_encoder(body), ensure_ascii=False, separators=(",", ":")).encode()
            t2 = time.perf_counter()
            s.rollback()
            s.close()
            got = dict(total=t2 - t0, db=spent["db"], decode=spent["decode"], work=t1 - t0 - spent["db"] - spent["decode"],
                       encode=t2 - t1, queries=spent["queries"], read=spent["bytes"], out=len(text), body=body, text=text)
            first = first or got
            best = got if best is None or got["total"] < best["total"] else best
        b = best
        print(f"{name:<22} total {b['total'] * 1000:6.0f} ms (first {first['total'] * 1000:.0f})  db {b['db'] * 1000:5.0f}  "
              f"decode {b['decode'] * 1000:5.0f}  work {b['work'] * 1000:5.0f}  encode {b['encode'] * 1000:4.0f}  "
              f"queries {b['queries']:3d}  JSON read {b['read'] // 1024:6d} KB  answer {b['out'] // 1024:5d} KB (gzip {len(gzip.compress(b['text'], 5)) // 1024})")
        shown = json.loads(b["text"])
        if isinstance(shown, dict):
            parts = {}
            for k, v in shown.items():
                if k == "import" and isinstance(v, dict):
                    parts.update({f"import.{j}": len(json.dumps(w)) // 1024 for j, w in v.items()})
                else:
                    parts[k] = len(json.dumps(v)) // 1024
            big = sorted(((v, k) for k, v in parts.items() if v), reverse=True)[:8]
            print("    KB by part: " + ", ".join(f"{k} {v}" for v, k in big))
        if profile:
            s = Session()
            user = s.get(User, member[0])
            p = cProfile.Profile()
            p.enable()
            fn(s, user)
            p.disable()
            s.close()
            rows = []
            for (file, line, fname), (cc, nc, tt, ct, _) in pstats.Stats(p).stats.items():
                if "apps/api" in file and ct > 0.005:
                    rows.append((ct, fname, nc))
            print("    slowest (profiled, so slower): " + ", ".join(f"{f} {ct * 1000:.0f} ms x{n}" for ct, f, n in sorted(rows, reverse=True)[:16]))

    run("Cut list + VFX", lambda s, u: editorial.get_vfx(asset_id, db=s, current_user=u), profile=True)
    run("Music", lambda s, u: editorial.get_cue_sheet(asset_id, db=s, current_user=u), profile=True)
    if cuts:
        run("older cut: VFX", lambda s, u: editorial.history_vfx(cuts[0][0], db=s, current_user=u))
        run("older cut: Music", lambda s, u: editorial.history_cues(cuts[0][0], db=s, current_user=u))
    run("Picture changes", lambda s, u: editorial.cut_diff_list(asset_id, None, None, db=s, current_user=u), profile=True)
    run("cuts list", lambda s, u: editorial.edit_history(project_id, db=s, current_user=u), profile=True)
    run("ADR", lambda s, u: adr.get_adr(asset_id, None, db=s, current_user=u))
    run("Continuity", lambda s, u: continuity.get_continuity(asset_id, db=s, current_user=u))
    run("Continuity sheet", lambda s, u: continuity.get_sheet(asset_id, db=s, current_user=u))
    if transcripts is not None:
        run("Transcript", lambda s, u: transcripts.get_transcript(asset_id, version, db=s, current_user=u))
    run("VFX deliveries", lambda s, u: vfx_deliveries.list_deliveries(project_id, BackgroundTasks(), str(asset_id), db=s, current_user=u))
    run("current cut", lambda s, u: editorial.current_cut(project_id, db=s, current_user=u))
    run("the asset", lambda s, u: assets.get_asset(asset_id, db=s, current_user=u))


if __name__ == "__main__":
    sys.exit(main())
