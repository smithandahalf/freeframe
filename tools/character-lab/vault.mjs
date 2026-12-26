// Private subprocess. No passphrase, plaintext or key in argv, environment or logs.
import {json} from 'node:stream/consumers'
import {createCipheriv,createDecipheriv,randomBytes,scryptSync} from 'node:crypto'

if (process.stdin.isTTY || process.stdout.isTTY) throw Error('Private pipes required')
const {project,passphrase,records,box}=await json(process.stdin)
const aad=Buffer.from(JSON.stringify(['character-lab',1,project]))
const salt=box ? Buffer.from(box.salt,'base64') : randomBytes(16)
const iv=box ? Buffer.from(box.iv,'base64') : randomBytes(12)
if (!project || passphrase.length<14 || salt.length!==16 || iv.length!==12) throw Error('Invalid vault input')
const key=scryptSync(passphrase,salt,32,{N:131072,r:8,p:1,maxmem:256*1024*1024})
if (box) {
  const decipher=createDecipheriv('aes-256-gcm',key,iv,{authTagLength:16})
  decipher.setAAD(aad)
  decipher.setAuthTag(Buffer.from(box.tag,'base64'))
  const plain=Buffer.concat([decipher.update(Buffer.from(box.data,'base64')),decipher.final()])
  process.stdout.write(plain)
} else {
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(aad)
  const data=Buffer.concat([cipher.update(JSON.stringify(records)),cipher.final()])
  const result={salt,iv,data,tag:cipher.getAuthTag()}
  process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(result).map(([k,v])=>[k,v.toString('base64')]))))
}
key.fill(0)
