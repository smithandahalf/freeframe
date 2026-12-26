#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
node --experimental-strip-types check.mjs
swift fixture.swift "$tmp/movie.mov"
echo '{"project":"test","asset":"generated","version":"1","spans":[[0,1],[1,2]]}' > "$tmp/job"
bash scan.sh "$tmp/job" "$tmp/movie.mov" "$tmp/report.ffcast" 2>"$tmp/log" || { cat "$tmp/log" >&2; exit 1; }
node --experimental-strip-types --input-type=module - "$tmp" <<'NODE'
import {readFileSync as read} from 'node:fs'
import {strict as assert} from 'node:assert'
import {unlock} from '../../apps/web/lib/character-lab.ts'
const dir=process.argv[2]
const report=new File([read(dir+'/report.ffcast')],'test.ffcast')
const key=read(dir+'/log','utf8').trim().split('\n').pop()
const job=JSON.parse(read(dir+'/job','utf8'))
await assert.rejects(unlock(report,'broken',job))
const result=await unlock(report,key,job)
assert.equal(result.voiceEnabled,false)
assert.equal(result.faces.length,0)
assert.ok(Math.abs(result.seconds-2)<0.05)
console.log('OK generated movie, offline picture scan and Web Crypto report round trip')
NODE
