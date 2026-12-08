'use strict'
/* 界面自己的协议层：velora://app/... → 我们的 ui.html + /api/* 路由。
   为什么不用 http 起服务：多一个端口就多一处「被局域网访问」的面，
   而且端口每次变，localStorage / fetch 基准路径跟着漂。自定义协议是固定的。
   为什么用「标准协议」注册：standard:true 之后相对路径、fetch('/api/x')、
   origin、Cookie 这些才按正常网页规则工作；ordinary 的自定义协议会被
   Chromium 当成不透明源，相对路径根本解析不出来。 */
const fs = require('node:fs')
const path = require('node:path')

const SCHEME = 'velora'
const HOST = 'app'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
}

/** 路径路由表：界面里的 /api/xxx → api.js 里的函数 */
const API = {
  '/api/bootstrap': 'bootstrap',
  '/api/edit': 'edit',
  '/api/settings': 'settings',
  '/api/ui': 'ui',
  '/api/workspace': 'workspace',
  '/api/scan': 'scan',
  '/api/library': 'library',
  '/api/index': 'indexStatus',
  '/api/templates': 'templates',
  '/api/audio': 'audio',
  '/api/models': 'models',
  '/api/plugins': 'plugins',
  '/api/agent': 'agent',
  '/api/tasks': 'tasks',
  '/api/works': 'works',
  '/api/projects': 'projects',
  '/api/skills': 'skills',
  '/api/conversations': 'conversations',
  '/api/hotspot': 'hotspot',
  '/api/openapi': 'openapi',
  '/api/legal': 'legal',
  '/api/integrity': 'integrity',
  '/api/publish': 'publish',
  '/api/chat': 'chat',
  '/api/steps': 'stepsPoll',
  '/api/kernel': 'kernelState',
  '/api/abilities': 'kernelAbility',
  '/api/localmodels': 'localmodels',
  '/api/agents': 'agents',
  '/api/workers': 'workers',
  '/api/voicemodels': 'voicemodels',
  '/api/kb': 'kb',
  '/api/brand': 'brand',
  '/api/usage': 'usage',
  '/api/deps': 'depsApi',
  '/api/docs': 'docs',
  '/api/customers': 'customers',
  '/api/analytics': 'analytics',
  '/api/reveal': 'reveal',
  '/api/multiversion': 'multiVersionTask',
  '/api/vision/analyze': 'visionAnalyze',
  '/api/assets/organize': 'assetsOrganize',
  '/api/assets': 'assetsIngest',
  '/api/update': 'update',
  '/api/ffmpeg': 'ffmpegInfo',
  '/api/plan': 'planApi',
  '/api/render': 'renderApi',
  '/api/timeline': 'timeline',
  '/api/hyperframes': 'hyperframes',
  '/api/websearch': 'websearch',
  '/api/image/generate': 'imageGenerate',
  '/api/video/generate': 'videoGenerate',
  '/api/image/reveal': 'imageReveal',
  '/api/asr_audio': 'asrAudio',
  '/api/one-click': 'oneClick',
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

/** 把磁盘文件变成 Response。找不到就 404，绝不返回空文件冒充成功。 */
function fileResponse(file, extraType) {
  try {
    const buf = fs.readFileSync(file)
    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': extraType || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      },
    })
  } catch {
    return new Response('not found: ' + path.basename(file), { status: 404 })
  }
}

/** 只允许访问 dir 里的文件，挡掉 ../ 和绝对路径。 */
/** 音频响应：必须支持 Range。
 *
 *  ★ 为什么不能直接 fileResponse：
 *    Chromium 播媒体会先发 `Range: bytes=0-` 探测，拿到 200 全量也能播，
 *    但拖动进度条 / 长时间音频会重新发带偏移的 Range 请求。
 *    只回 200 全量的话，播放到一半会重新从 0 开始，或者干脆只有声音没有时长。
 *    回 206 + Content-Range 才是标准做法（2026-11-22 播放按钮修好后实测需要）。 */
function audioResponse(file, req) {
  const stat = fs.statSync(file)
  const size = stat.size
  const type = MIME[path.extname(file).toLowerCase()] || 'audio/wav'
  const range = req && req.headers && (req.headers.get ? req.headers.get('range') : req.headers.range)
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim())
    if (m) {
      let start = m[1] === '' ? null : parseInt(m[1], 10)
      let end = m[2] === '' ? null : parseInt(m[2], 10)
      /* 尾段请求（bytes=-1024）表示「最后 1024 字节」 */
      if (start === null && end !== null) { start = Math.max(0, size - end); end = size - 1 }
      if (start === null) start = 0
      if (end === null || end >= size) end = size - 1
      if (start > end || start >= size) {
        return new Response('range not satisfiable', {
          status: 416, headers: { 'Content-Range': 'bytes */' + size },
        })
      }
      const fd = fs.openSync(file, 'r')
      const len = end - start + 1
      const buf = Buffer.alloc(len)
      try { fs.readSync(fd, buf, 0, len, start) } finally { fs.closeSync(fd) }
      return new Response(buf, {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
          'Content-Length': String(len),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache',
        },
      })
    }
  }
  return new Response(fs.readFileSync(file), {
    status: 200,
    headers: {
      'Content-Type': type,
      'Content-Length': String(size),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    },
  })
}

function inside(dir, rel) {
  const clean = String(rel || '').replace(/\.\./g, '').replace(/^\/+/, '')
  const abs = path.resolve(path.join(dir, clean))
  const root = path.resolve(dir)
  return abs === root || abs.startsWith(root + path.sep) ? abs : ''
}

/** 剪辑工程里的素材：宿主页面是 velora://app/，file:// 会被跨源拦掉。 */
function projectAsset(project, name) {
  const TL = require('./timeline')
  return inside(path.join(TL.projDir(project), 'assets'), name)
}

/**
 * 模板预览页。模板写的是相对路径 lib/xxx、assets/xxx，
 * 而 URL 是 /edt/<工程>/<模板名>，浏览器会按 /edt/<工程>/ 解析，
 * 所以这里把 <模板名> 当文件、其余相对路径都映射到 compositions/ 下。
 */
function templatePage(project, rest, auto, clipId, edit) {
  const TL = require('./timeline')
  const comps = path.join(TL.projDir(project), 'compositions')
  let rel = String(rest || '').replace(/\.\./g, '').replace(/^\/+/, '')
  if (!rel) return new Response('missing template', { status: 404 })
  let full = inside(comps, rel)
  if (!full || !fs.existsSync(full)) {
    if (!path.extname(rel)) full = inside(comps, rel + '.html')
  }
  if (!full || !fs.existsSync(full)) return new Response('no template: ' + rel, { status: 404 })

  // ★ 模板的配套资源（assets/rmark.png、lib/gsap.min.js、字体等）走的是同一个
  //   /edt/<工程>/assets/xxx 路由。它们是二进制文件，绝不能当 HTML 用 utf8 读出来
  //   ——否则浏览器拿到一份乱码 text/html，图片 naturalWidth=0 全部裂成小图标。
  //   只有 .html 才做下面的 GSAP 替换 + 自动播放注入；其余按真实 MIME 直接回文件。
  //   这是所有带图片的模板在剪辑台预览都会裂的通用根因，不只影创 logo 这一例。
  if (path.extname(full).toLowerCase() !== '.html') return fileResponse(full)

  let html = ''
  try { html = fs.readFileSync(full, 'utf8') } catch (e) {
    return new Response('template unreadable: ' + e.message, { status: 500 })
  }
  /* ★ 把这个片段填过的模板变量注进预览页。
     模板源码读的是 Object.assign({}, defaults, window.__hfVariables, scoped)，
     不给它 __hfVariables 就永远只显示模板自带的默认字（CLARITY）。
     后果：右侧面板改了字、工程 JSON 也存了，但画面一动不动 ——
     用户会以为「改字功能没做」。clip_id 由剪辑台的 iframe URL 带上。 */
  let varScript = ''
  if (clipId) {
    try {
      const d = TL.load(project)
      let hit = null
      for (const tr of (d && d.tracks) || []) {
        for (const c of tr.clips || []) {
          if (String(c.id) === String(clipId)) { hit = c; break }
        }
        if (hit) break
      }
      const vv = (hit && hit.vars) || {}
      if (Object.keys(vv).length) {
        varScript = '<script>window.__hfVariables=' +
          JSON.stringify(vv).replace(/</g, '\\u003c') + ';</script>'
      }
    } catch (e) { /* 注入失败不该让预览白屏，模板自己有默认值兜底 */ }
  }
  if (varScript) html = html.replace(/<head([^>]*)>/i, '<head$1>' + varScript)

  /* ★ 2026-11-24 修「component 类模板预览什么都没有」。
     实测 190 个 component 模板里绝大多数**不是完整 HTML 页面**，而是一段片段：
     没有 <!doctype>/<html>/<body>/<script>，只有 <div class="hf-catalog-xxx">…</div>
     和 <style>，文件尾注释写着
       "Paste the markup and CSS into a composition" +
       "Timeline integration: tl.fromTo(...)".
     浏览器拿到这样的文件只能渲染出一块静态结构（甚至因为缺 body 什么都不显示），
     自然没有动画 —— 这也是用户说的「只有个别模板能播」（能播的都是 block 整页）。
     所以这里识别「没有 <html 的片段」并补一层外壳：本地 GSAP + 一个组合容器，
     把片段里注释写的 tl.fromTo 时序原样执行，让动画真的跑起来。
     block 整页不受影响（有 <html，跳过这一步）。 */
  const isFragment = !/<html[\s>]/i.test(html)
  if (isFragment) {
    /* 从尾注释里取 Timeline integration 的 tl.* 调用。
       作者有两种写法：一行一句（含同一句里多个 tl.），和一行一个多行调用。
       只提取注释块里那一段，避免误扫到示例代码。 */
    let tlCalls = ''
    const commentBlocks = String(html).match(/<!--[\s\S]*?-->/g) || []
    for (const cb of commentBlocks) {
      /* 不能只搜 'timeline integration'：文件头注释也可能写这句
         （'Drive the timeline integration from a paused GSAP timeline'），
         必须要求后面紧跟冒号，才认作真正的时序说明块。 */
      if (!/Timeline integration\s*:/i.test(cb)) continue
      /* 去掉注释符号后按行处理：多行调用先归并到一行再判断 */
      const body = cb.replace(/^<!--/, '').replace(/-->$/, '')
      /* 每个 tl.xxx(...) 跨行时，先把它合并到一行：
         只有当一行以 tl. 开头时开启一条新调用，其余行追加到上一条末尾。 */
      const calls = []
      for (const rawLine of body.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line) continue
        if (/^tl\.[A-Za-z]+\(/.test(line)) calls.push(line)
        else if (calls.length) calls[calls.length - 1] += ' ' + line
      }
      for (const c of calls) {
        /* 只保留完整的调用（括号闭合、以 ; 或 } 结尾都算） */
        if (/tl\.(fromTo|from|to|set|add|call|play|restart)\b/.test(c)) {
          tlCalls += c.replace(/;?\s*$/, ';') + '\n'
        }
      }
    }
    if (!tlCalls) {
      tlCalls = "tl.to(root,{opacity:1,duration:0.6});"
    }
    const inner = html
    html = '<!doctype html><html><head><meta charset="utf-8">'
      + '<base href="' + '/edt/' + encodeURIComponent(project) + '/">'
      + '<script src="/tpllib/gsap.min.js"></script>'
      + '<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden;'
      + 'width:100%;height:100%}#hf-stage{position:relative;width:1920px;height:1080px;'
      + 'transform-origin:0 0;opacity:0}</style>'
      + '</head><body><div id="hf-stage">' + inner + '</div>'
      + '<script>\n'
      + 'window.__timelines = window.__timelines || {};\n'
      + 'var root=document.getElementById("hf-stage");\n'
      + 'var startTime=0;\n'
      + 'var tl=gsap.timeline({paused:true,repeat:-1});\n'
      + 'window.__timelines["main"]=tl;\n'
      + 'try{\n' + tlCalls + '\n}catch(e){console.error("模板时序执行失败",e)}\n'
      + 'tl.play(0);\n'
      + '</script></body></html>'
  }

  // 模板里多半写的是公网 CDN。软件自称「断网也能用」，先把 GSAP 换成本地副本。
  html = html.replace(/<script[^>]+src=["'][^"']*gsap[^"']*["'][^>]*>\s*<\/script>/gi,
    '<script src="/tpllib/gsap.min.js"></script>')
  if (auto) {
    /* ★ 预览黑屏根因：几乎所有模板都用 gsap.timeline({paused:true})，
       所有元素初始 opacity:0，必须调 play() 才显现。原实现靠注入脚本去
       遍历 window.__timelines 再 play(0) —— 但这依赖两个脆弱前提：
       ①模板把 timeline 挂到 __timelines（部分模板没挂）②load 时序恰好对。
       只要有一条不满足，画面就停在初始帧（全黑），用户看到「先看看是黑屏」。

       根因级修法：直接把源码里的 {paused:true} 改成自动播放 + 循环。
       这样 timeline 一创建就开始跑，不依赖任何变量约定和注入时序。
       保留 __timelines 遍历作兜底（对没用 paused:true 却手动暂停的模板）。 */
    html = html.replace(/paused\s*:\s*true/gi, 'paused:false,repeat:-1')
    html = html.replace('</body>', `<script>
(function(){
  function play(){
    var t=window.__timelines||{};
    var keys=Object.keys(t);
    for (var i=0;i<keys.length;i++){
      var tl=t[keys[i]];
      if(!tl||!tl.paused)continue;   /* 已在自动播放的不重复触发 */
      try{ if(tl.play) tl.play(0); else if(tl.restart) tl.restart(); }catch(e){}
    }
  }
  /* 多级兜底：初始化后、load 后各查一次，覆盖同步/异步两种脚本写法。 */
  setTimeout(play,60);
  if(document.readyState==='complete') setTimeout(play,260);
  else window.addEventListener('load',function(){setTimeout(play,260)});
})();
</script></body>`)
  }
  /* ★ 点画面上的文字直接改（2026-11-21 用户要求）。
     以前改字只能在右侧面板的输入框里对着「原文 / 空白」改，用户的原话是
     「直接从视频上面点击就可以更改，不要从右侧面板改」。
     这里给模板预览页注入一段交互：鼠标移上去把可改的文字框出来，点一下就
     变成可编辑，改完把「原文 → 新文字」postMessage 给剪辑台，由剪辑台去写
     clip.edits。为什么不在 iframe 里直接改 DOM：模板会重新执行时间轴，
     直接改 DOM 下次 seek 就被覆盖；而写 clip.edits 是走「生成副本 + 重载预览」
     那条已经验证过的路，预览和成片吃同一份字节。
     匹配用「原文文字」而不是 t3 这种编号：编号是源文件扫描顺序，
     渲染后的 DOM 里顺序未必一致（条件渲染、伪元素、SVG），原文比对才稳。 */
  if (edit) {
    html = html.replace('</body>', `<style>
#rc-edit-hi{position:fixed;pointer-events:none;z-index:2147483647;border:1px solid #1B8B7E;
  background:rgba(27,139,126,.10);border-radius:3px;display:none;transition:none}
</style>
<script>
(function(){
  var SKIP={SCRIPT:1,STYLE:1,NOSCRIPT:1,TEXTAREA:1,TITLE:1,IFRAME:1,SVG:1,CANVAS:1,HEAD:1};
  var cid='';
  try{cid=new URLSearchParams(location.search).get('c')||''}catch(e){}
  var hi=document.createElement('div');hi.id='rc-edit-hi';document.documentElement.appendChild(hi);
  var editing=false, cur=null, orig='';

  /* 找一个元素「直接挂在它下面的第一段非空文字」——
     模板里的文字基本都是直接写在样式元素里（<div class="tagline">文字</div>），
     所以取直接子文字节点命中率最高，也不会误改到整块容器的拼接文本。 */
  function textNodeOf(el){
    if(!el||!el.childNodes)return null;
    var best=null,bestLen=0;
    for(var i=0;i<el.childNodes.length;i++){
      var n=el.childNodes[i];
      if(n.nodeType!==3)continue;
      var t=(n.nodeValue||'').replace(/\s+/g,' ').trim();
      if(t.length>bestLen){best=n;bestLen=t.length}
    }
    return best;
  }
  function usable(el){
    if(!el||!el.nodeName)return false;
    if(SKIP[el.nodeName])return false;
    if(el.closest&&el.closest('script,style,noscript,textarea,title,iframe,svg,canvas'))return false;
    var st=getComputedStyle(el);
    if(st.display==='none'||st.visibility==='hidden')return false;
    if(+st.opacity<0.06)return false;
    return true;
  }
  function targetOf(e){
    var el=e.target;
    for(var i=0;i<4&&el;i++){
      if(usable(el)&&textNodeOf(el))return el;
      el=el.parentElement;
    }
    return null;
  }
  document.addEventListener('mousemove',function(e){
    if(editing){hi.style.display='none';return}
    var el=targetOf(e);
    if(!el){hi.style.display='none';document.body.style.cursor='';return}
    var r=el.getBoundingClientRect();
    hi.style.display='block';
    hi.style.left=(r.left-2)+'px';hi.style.top=(r.top-2)+'px';
    hi.style.width=(r.width+4)+'px';hi.style.height=(r.height+4)+'px';
    document.body.style.cursor='text';
  },true);

  function finish(commit){
    if(!editing)return;
    editing=false;
    var el=cur; cur=null;
    if(!el)return;
    var now=(el.textContent||'').replace(/\s+/g,' ').trim();
    el.removeAttribute('contenteditable');
    el.style.outline='';el.style.cursor='';
    try{window.getSelection().removeAllRanges()}catch(e){}
    if(commit&&now&&now!==orig){
      try{window.parent.postMessage({__rc:1,kind:'text-edit',clip:cid,from:orig,to:now},'*')}catch(e){}
    }else if(!commit){
      el.textContent=orig;
    }
  }
  document.addEventListener('mousedown',function(e){
    if(editing){e.stopPropagation();e.preventDefault();return}
    var el=targetOf(e);
    if(!el)return;
    e.stopPropagation();e.preventDefault();
    editing=true;cur=el;
    orig=(el.textContent||'').replace(/\s+/g,' ').trim();
    el.setAttribute('contenteditable','plaintext-only');
    el.style.outline='1.5px solid #1B8B7E';
    el.style.outlineOffset='2px';
    el.focus();
    try{
      var r=document.createRange();r.selectNodeContents(el);
      var s=window.getSelection();s.removeAllRanges();s.addRange(r);
    }catch(e){}
    hi.style.display='none';
  },true);
  document.addEventListener('keydown',function(e){
    if(!editing)return;
    if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();e.stopPropagation();finish(true);}
    else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finish(false);}
  },true);
  document.addEventListener('blur',function(){if(editing)finish(true)},true);
  /* 模板自己的点击/拖拽逻辑不要在这时候抢事件 */
  document.addEventListener('click',function(e){if(editing){e.stopPropagation();e.preventDefault()}},true);
})();
</script></body>`)
  }

  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

/** 工程素材缩略图：第一次请求现抽一帧，之后直接复用。 */
async function projectThumb(project, name) {
  const TL = require('./timeline')
  const A = require('./assets')
  const P = require('./paths')
  const full = projectAsset(project, name)
  if (!full || !fs.existsSync(full)) return new Response('no asset', { status: 404 })
  const dir = path.join(TL.projDir(project), '缩略图')
  P.ensureDir(dir)
  const out = path.join(dir, String(name).replace(/[^\w\u4e00-\u9fa5.-]+/g, '_') + '.jpg')
  if (!fs.existsSync(out)) {
    const ext = path.extname(full).toLowerCase()
    const kind = P.IMAGE_EXT.has(ext) ? '图片' : '视频'
    try { await A.thumb(full, kind, out) } catch (e) { /* 抽帧失败就走下面的 404 */ }
  }
  return fs.existsSync(out) ? fileResponse(out) : new Response('no thumb', { status: 404 })
}

/**
 * 造一个 protocol.handle 用的处理函数。
 * @param {object} opt {root: 静态文件根目录, homePage: 首页文件名}
 */
function handler(opt) {
  const root = opt.root
  const homePage = opt.homePage || 'ui.html'
  return async function handle(req) {
    let u
    try { u = new URL(req.url) } catch (e) { return new Response('bad url', { status: 400 }) }
    let p = decodeURIComponent(u.pathname || '/')

    // ── 客户产出 / 素材缩略图 / 模板缩略图 ──
    // 这些 URL 是相对 velora://app/ 解析出来的。旧版把这些目录开成了本机 HTTP 服务，
    // 这一版没有 HTTP，缺一条就整墙碎图（素材页 404 的根因）。
    if (p.startsWith('/缩略图/')) {
      const C = require('./core')
      const f = inside(C.custPaths().thumbs, p.slice('/缩略图/'.length))
      return f ? fileResponse(f) : new Response('forbidden', { status: 403 })
    }
    if (p.startsWith('/gen/')) {
      const C = require('./core')
      const f = inside(C.custPaths().images, p.slice('/gen/'.length))
      return f ? fileResponse(f) : new Response('forbidden', { status: 403 })
    }
    if (p.startsWith('/vid/')) {
      const C = require('./core')
      const f = inside(C.custPaths().videos, p.slice('/vid/'.length))
      return f ? fileResponse(f) : new Response('forbidden', { status: 403 })
    }
    /* ★ 配音试听 / 成片配音的音频。
       以前 fileUrl() 把绝对路径压成 '/voice/文件名.wav' 交给前端，但这里根本没有
       /voice/ 这条路由 —— 每个音色的播放按钮都拿到 404，表现是「播放点了没反应」
       （2026-11-22 用户报「所有的播放按钮都无效」）。
       这里按文件名在「当前客户产出/配音」里找；找不到再全局扫一遍各客户目录，
       因为试听是即时产物，用户切过客户后旧文件还在原来那个客户目录下。 */
    if (p.startsWith('/voice/')) {
      const C = require('./core')
      const name = p.slice('/voice/'.length)
      if (!name || name.indexOf('/') >= 0) return new Response('bad name', { status: 400 })
      const tryDirs = []
      try { tryDirs.push(C.custPaths().voice) } catch (e) {}
      try { tryDirs.push(path.join(C.custPaths('影创').root, '产出', '配音')) } catch (e) {}
      let hit = ''
      for (const d of tryDirs) {
        const f = inside(d, name)
        if (f && fs.existsSync(f)) { hit = f; break }
      }
      if (!hit) {
        try {
          const P2 = require('./paths')
          const base = P2.customers_dir
          for (const cust of fs.readdirSync(base)) {
            const f = path.join(base, cust, '产出', '配音', name)
            if (fs.existsSync(f)) { hit = f; break }
          }
        } catch (e) {}
      }
      if (!hit) return new Response('not found: ' + name, { status: 404 })
      return audioResponse(hit, req)
    }
    if (p.startsWith('/tplthumb/')) {
      const T = require('./templates')
      const f = inside(T.thumbsRoot(), p.slice('/tplthumb/'.length))
      return f ? fileResponse(f) : new Response('forbidden', { status: 403 })
    }
    if (p === '/tpllib/gsap.min.js') {
      return fileResponse(path.join(__dirname, 'vendor', 'gsap.min.js'))
    }
    // 剪辑台 iframe：工程素材 / 模板页
    if (p.startsWith('/ed/')) {
      const parts = p.slice('/ed/'.length).split('/')
      const project = parts.shift() || ''
      const f = projectAsset(project, parts.join('/'))
      return f ? fileResponse(f) : new Response('no asset', { status: 404 })
    }
    if (p.startsWith('/edthumb/')) {
      const parts = p.slice('/edthumb/'.length).split('/')
      const project = parts.shift() || ''
      return projectThumb(project, parts.join('/'))
    }
    if (p.startsWith('/edt/')) {
      const parts = p.slice('/edt/'.length).split('/')
      const project = parts.shift() || ''
      return templatePage(project, parts.join('/'), u.searchParams.get('auto') === '1', u.searchParams.get('c') || '', u.searchParams.get('edit') === '1')
    }

    // ── 接口 ──
    if (p.startsWith('/api/')) {
      const fn = API[p]
      if (!fn) return json({ ok: false, error: '这个接口还没接：' + p }, 404)
      let body = {}
      if (req.method === 'POST') {
        try { body = await req.json() } catch (e) { body = {} }
      } else {
        body = Object.fromEntries(u.searchParams.entries())
      }
      try {
        const api = require('./api')
        const r = await api[fn](body || {})
        return json(r && typeof r === 'object' ? r : { ok: true, data: r })
      } catch (e) {
        // 后端炸了要如实说，不能伪装成「没有数据」——界面会把空当正常结果画出来，
        // 用户看到的是「什么都没变」，排查时完全没有线索。
        console.error('[ui] /api 出错', p, e)
        return json({ ok: false, error: '接口出错：' + String(e && e.message || e) })
      }
    }

    // ── 静态 ──
    if (p === '/' || p === '') p = '/' + homePage
    const rel = path.normalize(p).replace(/^(\.\.[/\\])+/, '').replace(/^\/+/, '')
    const file = path.join(root, rel)
    if (!file.startsWith(root)) return new Response('forbidden', { status: 403 })
    try {
      const buf = fs.readFileSync(file)
      return new Response(buf, {
        status: 200,
        headers: { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' },
      })
    } catch (e) {
      return new Response('not found: ' + rel, { status: 404 })
    }
  }
}

module.exports = { SCHEME, HOST, handler, API, MIME }
