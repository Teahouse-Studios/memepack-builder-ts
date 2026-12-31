import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inflateRawSync } from 'node:zlib'
import { JavaPackBuilder, ModuleParser } from '../lib/index.js'

// These small fixtures only use yazl's addBuffer entries, with sizes in the local headers.
function readEntries(zip) {
  const files = new Map()
  let offset = 0
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(zip.readUInt16LE(offset + 8), 8) // deflate
    const size = zip.readUInt32LE(offset + 18)
    const nameEnd = offset + 30 + zip.readUInt16LE(offset + 26)
    const name = zip.toString('utf8', offset + 30, nameEnd)
    const start = nameEnd + zip.readUInt16LE(offset + 28)
    assert.ok(!files.has(name), `duplicate entry: ${name}`)
    files.set(name, inflateRawSync(zip.subarray(start, start + size)).toString('utf8'))
    offset = start + size
  }
  return files
}

const language = { zh_meme: { name: 'Test', region: 'Test', bidirectional: false } }
const text = { 'sample.key': 'example' }
const langDir = 'assets/minecraft/lang'

async function build(t, type, compatible, { includeZhCn, omitLanguage } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'java-pack-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'sample')
  await mkdir(join(dir, langDir), { recursive: true })
  const manifest = { type: 'resource', name: 'sample', author: [], description: '' }
  // Removing the 'language' key must not remove unrelated single-letter keys.
  const meta = { pack: { description: 'sample', pack_format: 1 }, a: 'keep' }
  if (!omitLanguage) meta.language = language
  await writeFile(join(dir, 'module_manifest.json'), JSON.stringify(manifest))
  await writeFile(join(dir, 'pack.mcmeta'), JSON.stringify(meta))
  await writeFile(join(dir, langDir, 'zh_meme.json'), JSON.stringify(text))
  if (includeZhCn) {
    await writeFile(join(dir, langDir, 'zh_cn.json'), JSON.stringify({ 'sample.key': 'other' }))
  }
  const priority = join(root, 'priority.txt')
  const mapping = join(root, 'mapping.json')
  await writeFile(priority, 'sample')
  await writeFile(mapping, JSON.stringify({ 'sample.key': 'old.key' }))

  const parser = new ModuleParser()
  parser.addSearchPaths(root)
  const modules = await parser.searchModules()
  const builder = new JavaPackBuilder(modules, priority, mapping)
  const zip = await builder.build({
    platform: 'java',
    type,
    compatible,
    format: type === 'legacy' ? 3 : 9,
    modules: { resource: ['sample'], collection: [] },
    mod: [],
  })
  return readEntries(zip)
}

for (const [type, compatible, filename] of [
  ['normal', false, 'zh_meme.json'],
  ['normal', true, 'zh_cn.json'],
  ['legacy', false, 'zh_meme.lang'],
  ['legacy', true, 'zh_cn.lang'],
]) {
  test(`${type}, compatible=${compatible}: ${filename} and matching pack metadata`, async (t) => {
    const files = await build(t, type, compatible)
    const path = `${langDir}/${filename}`
    assert.deepEqual([...files.keys()].sort(), [path, 'pack.mcmeta'])
    if (type === 'legacy') {
      assert.equal(files.get(path), 'old.key=example')
    } else {
      assert.deepEqual(JSON.parse(files.get(path)), text)
    }
    assert.deepEqual(JSON.parse(files.get('pack.mcmeta')), {
      pack: { description: 'sample', pack_format: type === 'legacy' ? 3 : 9 },
      ...(compatible ? {} : { language }),
      a: 'keep',
    })
  })
}

test('legacy without compatibility keeps both input languages distinct', async (t) => {
  const files = await build(t, 'legacy', false, { includeZhCn: true })
  assert.equal(files.get(`${langDir}/zh_cn.lang`), 'old.key=other')
  assert.equal(files.get(`${langDir}/zh_meme.lang`), 'old.key=example')
})

test('compatible mode also preserves unrelated keys when language is absent', async (t) => {
  const files = await build(t, 'legacy', true, { omitLanguage: true })
  assert.deepEqual(JSON.parse(files.get('pack.mcmeta')), {
    pack: { description: 'sample', pack_format: 3 },
    a: 'keep',
  })
})
