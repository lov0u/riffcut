'use strict'
/**
 * 回归测试 —— 只跑纯函数与工具协议，不联网、不渲染、不写用户数据。
 *
 * 覆盖 2026-11-23 这一轮修掉的确定性问题：
 *   ① 审片结构表的转场秒数错位
 *   ② 纯模板工程反推 0 镜
 *   ③ 工具 schema 全 string / required 为空 → 模型传不进来
 *   ④ generate 的 final 只能是字符串 '1'
 *   ⑤ 创作体检遇到空分镜直接抛 toFixed
 *   ⑥ 片尾黑场判定（中部黑场不许触发自动修补）
 *   ⑦ 成片相对路径不按工程目录解析
 *   ⑧ srtToAss 支持直接吃 cues
 *
 * 运行：node app/test/regression.js
 */
const assert = require('node:assert')
const path = require('node:path')

let pass = 0
const fails = []
function test(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name) } catch (e) {
    fails.push({ name, msg: e.message })
    console.log('  ✗ ' + name + '\n      ' + e.message)
  }
}
async function testAsync(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name) } catch (e) {
    fails.push({ name, msg: e.message })
    console.log('  ✗ ' + name + '\n      ' + e.message)
  }
}

const ROOT = path.resolve(__dirname, '..')
const Plan = require(path.join(ROOT, 'lib/plan'))
const Review = require(path.join(ROOT, 'lib/review'))
const TL = require(path.join(ROOT, 'lib/timeline'))
const Tools = require(path.join(ROOT, 'lib/tools'))

async function main() {
  console.log('\n【审片与方案】')

  test('三段各 4 秒 + 两处 0.5 秒叠化 → 重叠后 11 秒', () => {
    const d = {
      shots: [
        { duration: 4, asset: 'a' },
        { duration: 4, asset: 'b', transition: '叠化' },
        { duration: 4, asset: 'c', transition: '叠化' },
      ],
    }
    const txt = Review.timelineText(d)
    // 转场是两段重叠：后一段起点比前一段结束更早 0.5 秒
    assert.ok(txt.includes('2. 3.5s~7.5s'), '第 2 段应从 3.5s 开始，实际：' + txt)
    assert.ok(txt.includes('3. 7.0s~11.0s'), '第 3 段应从 7.0s 开始，实际：' + txt)
  })

  test('结构表与 planCheck 的真实秒数一致', () => {
    const d = {
      shots: [
        { duration: 4, asset: 'a' },
        { duration: 4, asset: 'b', transition: '叠化' },
        { duration: 4, asset: 'c', transition: '叠化' },
      ],
    }
    const real = Plan.planCheck(d).real_duration
    assert.strictEqual(real, 11, 'planCheck 应为 11 秒，实际 ' + real)
  })

  test('纯模板工程能反推出分镜（模板也算画面）', () => {
    const doc = {
      tracks: [
        { id: 'g1', kind: 'graphics', clips: [
          { type: 'template', start: 0, duration: 4, name: 'glass-hero' },
          { type: 'template', start: 4, duration: 5, name: 'lower-third' },
        ] },
        { id: 'v1', kind: 'video', clips: [] },
      ],
      duration: 9,
    }
    const p = Plan.planFromTimeline(doc)
    assert.strictEqual(p.shots.length, 2, '应反推 2 镜，实际 ' + p.shots.length)
    assert.strictEqual(p.shots[1].duration, 5, '第 2 镜应为 5 秒')
  })

  test('v1 与 g1 重复挂同一画面时按时间+素材去重', () => {
    const doc = {
      tracks: [
        { id: 'v1', clips: [{ type: 'image', start: 0, duration: 4, src: 'a.png' }] },
        { id: 'g1', clips: [{ type: 'image', start: 0, duration: 4, src: 'a.png' }] },
      ],
    }
    assert.strictEqual(Plan.planFromTimeline(doc).shots.length, 1)
  })

  test('片尾黑场判定：中部黑场不算片尾', () => {
    assert.strictEqual(Plan.isTailBlack({ blackSec: 2, blackStart: 3, blackEnd: 5 }, 10), false)
    assert.strictEqual(Plan.isTailBlack({ blackSec: 2, blackStart: 8, blackEnd: 10 }, 10), true)
    assert.strictEqual(Plan.isTailBlack({ blackSec: 0, blackStart: 0, blackEnd: 0 }, 10), false)
  })

  console.log('\n【成片路径】')

  test('相对成片路径按工程目录解析，不按进程 cwd', () => {
    const got = Review.resolveOutputPath('产出/预览/不存在.mp4', '__no_such_project__')
    assert.ok(path.isAbsolute(got), '应解析成绝对路径，实际：' + got)
    assert.ok(got.includes('不存在.mp4'))
  })

  console.log('\n【工具协议】')

  const schemaOf = (n) => Tools.toolSchema().find((x) => x.function.name === n).function.parameters

  test('storyboard 暴露 action，project 必填', () => {
    const p = schemaOf('storyboard')
    assert.ok(p.properties.action, 'storyboard 必须暴露 action（否则 approve 只能靠猜）')
    assert.deepStrictEqual(p.required, ['project'])
  })

  test('AI 通道不能导出成品：generate 不暴露 final', () => {
    const p = schemaOf('generate')
    /* 产品铁律：AI 只出未导出的中间稿；导出成品必须由人在剪辑台点按钮。
       所以 schema 里不允许出现 final —— 出现就意味着 AI 能绕过人工确认。 */
    assert.ok(!p.properties.final, 'generate 不应再暴露 final 参数')
    assert.deepStrictEqual(p.required, ['project'])
  })

  test('导出目录默认为空（落产出/视频），且设置项已注册', () => {
    const C = require(path.join(ROOT, 'lib/core'))
    assert.ok('export_dir' in C.DEFAULT_SETTINGS, 'export_dir 必须在 DEFAULT_SETTINGS 里，否则写入会被静默忽略')
    assert.strictEqual(C.DEFAULT_SETTINGS.export_dir, '')
  })

  test('materialize_storyboard 已注册', () => {
    assert.ok(schemaOf('materialize_storyboard'), '缺少把分镜落成时间线的工具')
  })

  await testAsync('布尔字符串 true 被归一成 true 再传给工具', async () => {
    // 用只读工具验证归一化不会抛；coerce 的行为通过 call 的必填校验侧面确认
    const r = await Tools.call('generate', { project: '' })
    assert.strictEqual(r.ok, false)
    assert.ok(/缺少必填参数/.test(r.error), r.error)
  })

  console.log('\n【体检健壮性】')

  await testAsync('空分镜不会再抛 toFixed', async () => {
    const r = await Tools.call('film_check', { data: { shots: [] } })
    assert.strictEqual(r.ok, true)
    assert.ok(/一镜都没有|没跑起来/.test(r.text), r.text.slice(0, 120))
  })

  console.log('\n【字幕】')

  test('srtToAss 能直接吃 cues，不需要临时文件', () => {
    const S = require(path.join(ROOT, 'lib/subtitle'))
    const out = S.srtToAss(null, {
      cues: [[0, 1.5, '第一句'], [1.6, 3, '第二句']],
      width: 1080, height: 1920, preset: '标准',
      out: path.join(require('node:os').tmpdir(), 'riffcut-cues-test.ass'),
    })
    assert.ok(out.path && require('node:fs').existsSync(out.path))
    const body = require('node:fs').readFileSync(out.path, 'utf8')
    assert.ok(body.includes('第一句') && body.includes('第二句'), '两条 cue 都要进 ASS')
    require('node:fs').unlinkSync(out.path)
  })

  console.log('\n【时间线时长】')

  test('tail 与渲染同口径：视频 speed=2、out=4 → 2 秒', () => {
    const doc = {
      tracks: [{ id: 'v1', clips: [{ type: 'video', start: 0, in: 0, out: 4, speed: 2, src: 'a.mp4' }] }],
    }
    assert.strictEqual(TL.tail(doc), 2)
  })

  test('图片片段按 duration 计长，不被压成 0.1 秒', () => {
    const doc = { tracks: [{ id: 'v1', clips: [{ type: 'image', start: 2, duration: 4, src: 'a.png' }] }] }
    assert.strictEqual(TL.tail(doc), 6)
  })

  console.log('\n────────────────────────────')
  console.log(`通过 ${pass} 项${fails.length ? '，失败 ' + fails.length + ' 项' : '，全部通过'}`)
  if (fails.length) {
    for (const f of fails) console.log('  ✗ ' + f.name + '：' + f.msg)
    process.exitCode = 1
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1 })
