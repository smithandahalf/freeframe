import {test,expect} from '@playwright/test'
import {API,APP,A,makeWorld,review,serveApi} from './workspace-world'

test('Temp and Master audition the full file separately from cut playback',async({page})=>{
  const w=makeWorld()
  const cue=w.sheet(null,'v3',3,'sheet.aaf').cues[0]
  const files={temp:{name:'demo.wav'},master:{name:'mix.wav'}}
  Object.assign(cue,{files})
  await serveApi(page,w)
  await page.route(API+'/assets/'+A+'/cue-sheet/cues/*/play',route=>{
    if(route.request().method()==='OPTIONS')return route.fallback()
    return route.fulfill({headers:{'access-control-allow-origin':APP,'access-control-allow-credentials':'true'},
      json:{cue_id:cue.id,source_name:cue.source_name,record_in:cue.record_in,record_out:cue.record_in+48,
        fps:23.976,placed:true,files,source:{length:12,tc:null},
        pieces:[{in:cue.record_in,out:cue.record_in+48,sec:3,fade_in:6,fade_out:0,gain:1,curve:[]}]}})
  })
  // A short PCM file at two different lengths, with no project media.
  await page.route(APP+'/song-*.wav',route=>{
    const size=8000*2*(route.request().url().includes('temp')?12:16)
    const wav=Buffer.alloc(44+size)
    wav.write('RIFF');wav.writeUInt32LE(size+36,4);wav.write('WAVEfmt ',8)
    wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22)
    wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28)
    wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(size,40)
    const range=route.request().headers().range?.match(/bytes=(\d+)-(\d*)/)
    const start=Number(range?.[1]||0),end=Number(range?.[2]||wav.length-1)
    return route.fulfill({status:range?206:200,contentType:'audio/wav',body:wav.subarray(start,end+1),
      headers:range?{'Content-Range':`bytes ${start}-${end}/${wav.length}`,'Accept-Ranges':'bytes'}:{}})
  })
  await page.route(API+'/assets/'+A+'/cue-sheet/music-file?*',route=>{
    if(route.request().method()==='OPTIONS')return route.fallback()
    const slot=new URL(route.request().url()).searchParams.get('slot')
    return route.fulfill({headers:{'access-control-allow-origin':APP,'access-control-allow-credentials':'true'},
      json:{url:APP+'/song-'+slot+'.wav',link:false}})
  })
  await page.goto((process.env.WORKSPACE_PREFIX??'')+review('/cue-sheet?version=v3'))
  const row=page.locator('[data-cue-row="0"]')
  const temp=row.getByRole('button',{name:'Temp demo.wav'})
  const picture=page.locator('[data-workspace-picture] [data-stage] video')
  await expect(temp).toBeVisible()
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('video')).some(v=>v.readyState>=2))
  const time=await picture.evaluate((v:HTMLVideoElement)=>v.currentTime)
  await temp.click()
  const seek=page.getByRole('slider',{name:'Seek in full song'})
  await expect(seek).toHaveAttribute('max','12')
  await expect(page.getByText('Temp · Full song')).toBeVisible()
  await expect(page.getByText('Loading waveform…',{exact:true})).toHaveCount(0)
  await expect.poll(async()=>Number(await seek.inputValue())).toBeGreaterThan(0)
  await temp.click()
  await seek.press('Home')
  await expect(seek).toHaveValue('0')
  await temp.click()
  await expect.poll(async()=>Number(await seek.inputValue())).toBeGreaterThan(0)
  await page.getByText('Play from cue · 0:03').click()
  await expect.poll(async()=>Number(await seek.inputValue())).toBeGreaterThanOrEqual(3)
  await temp.click()
  await expect(temp).toHaveAttribute('title',/Play full/)
  const at=Number(await seek.inputValue())
  await page.getByText('Switch to Master').click()
  await expect(seek).toHaveAttribute('max','16')
  await expect(page.getByText('Master · Full song')).toBeVisible()
  await expect(seek.locator('..').locator('svg path')).toHaveCount(1)
  await expect(page.getByText('Waveform unavailable')).toHaveCount(0)
  await expect.poll(async()=>Number(await seek.inputValue())).toBeCloseTo(at,2)
  await expect(page.getByText('Cue start unavailable')).toBeVisible()
  await seek.press('End')
  await page.getByText('Switch to Temp').click()
  await expect(page.getByText(/This version ends earlier/)).toBeVisible()
  expect(await picture.evaluate((v:HTMLVideoElement)=>v.currentTime)).toBeCloseTo(time,3)
  await row.getByRole('button',{name:/music on its own/}).click()
  await expect(seek).toHaveCount(0)
  await expect(page.getByText('Edited cue',{exact:true})).toBeVisible()
  await expect(page.getByRole('radiogroup',{name:'What you hear'})).toBeVisible()
})
