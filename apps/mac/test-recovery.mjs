// Run with node --test apps/mac/test-recovery.mjs. No real server or account.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync(new URL('./FreeFrame/main.swift',import.meta.url),'utf8')
const script = source.split('func showError(')[1].split('<script>')[1].split('</script>')[0]
function fixture(){
  const calls = []
  const buttons = {pause:{},status:{},server:{},retry:{}}
  let tick,online
  runInNewContext(script,{
    document:{getElementById:id=>buttons[id]},
    window:{addEventListener:(event,fn)=>{if(event==='online')online=fn}},
    webkit:{messageHandlers:{freeframe:{postMessage:({kind})=>calls.push(kind)}}},
    setInterval(fn,ms){assert.equal(ms,1000);tick=fn;return 1},
    clearInterval(){tick=()=>{}}
  })
  return {calls,buttons,online,advance(n){while(n-->0)tick()}}
}

test('automatic retry fires only once, even after reconnect',()=>{
  const {calls,buttons,online,advance}=fixture()
  advance(14)
  assert.equal(buttons.status.textContent,'Retrying in 1 s')
  assert.deepEqual(calls,[])
  advance(1)
  online()
  buttons.retry.onclick()
  assert.deepEqual(calls,['retry'])
})
test('pause survives reconnect until resumed',()=>{
  const {calls,buttons,online,advance}=fixture()
  buttons.pause.onclick()
  advance(16)
  online()
  assert.deepEqual(calls,[])
  buttons.pause.onclick()
  online()
  assert.deepEqual(calls,['retry'])
})
test('editing the server stops retries and leaves manual retry available',()=>{
  const {calls,buttons,online,advance}=fixture()
  buttons.server.onclick()
  advance(30)
  online()
  assert.deepEqual(calls,['server'])
  buttons.retry.onclick()
  assert.deepEqual(calls,['server','retry'])
})
