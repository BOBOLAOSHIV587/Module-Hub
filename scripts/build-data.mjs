// 生成 data.json：把 BOBOLAOSHIV587/Rules 仓库里的模块 / 插件 / 配置整理成一个文件。
// 由 GitHub Actions 定时运行（见 .github/workflows/update-data.yml），也可以本地运行：node scripts/build-data.mjs
// 下面「分类规则 / 作者解析 / 文件头解析」的代码直接取自 index.html，两边解析结果保持一致。
// 如果以后改了 index.html 里的这些规则，记得同步到这里。

import fs from 'node:fs/promises';

// ===== 数据源（要换仓库只改这里） =====
const OWNER = 'BOBOLAOSHIV587';
const REPO = 'Rules';
const BRANCHES = ['main', 'master'];
const SOURCE_ID = 'bobo-rules';
const SOURCE_LABEL = 'BOBO Rules';

const OUT_FILE = new URL('../data.json', import.meta.url);
const TOKEN = process.env.GITHUB_TOKEN || '';
const CONCURRENCY = 16;

// ===== 与 index.html 相同的解析逻辑 =====
const CATEGORY_RULES = [
  { key: 'BOBO Task',    label: '签到工具' },
  { key: 'BOBO面板模块',  label: '插件面板' },
  { key: 'BOBO Enhance', label: '功能增强' },
  { key: 'BOBO Premium', label: '会员解锁' },
  { key: 'BOBO AD',      label: '去广告' },
  { key: 'BOBO TikTok',  label: 'TikTok解锁' }
];
const BASE_CATEGORY_LIST = ['全部', ...CATEGORY_RULES.map(r => r.label), '其他'];
const QX_EXTRA_CATEGORIES = ['节点Geo检查器', '检测工具'];

// QX 专属 JS 文件夹映射
const QX_EXTRA_FOLDERS = [
  { prefix: 'quantumultx/geolocationchecker/', category: '节点Geo检查器' },
  { prefix: 'quantumultx/scripts/check/',      category: '检测工具' }
];


function mapCategory(rawCategory = '') {
  const normalized = rawCategory.trim().toLowerCase();
  if (!normalized) return '其他';
  const hit = CATEGORY_RULES.find(r => normalized.includes(r.key.toLowerCase()));
  return hit ? hit.label : '其他';
}

// ===== 4. 多作者解析 =====
function parseAuthors(rawAuthor = '') {
  const cleaned = rawAuthor.trim();
  if (!cleaned) return [];

  const urls = [];
  const masked = cleaned.replace(/\[\s*(https?:\/\/[^\]\s]+)\s*\]/g, (_, url) => {
    urls.push(url.trim());
    return `__URL_${urls.length - 1}__`;
  });

  const parts = masked
    .split(/\s*(?:[,，;；、&]|(?:\s+\/\s+)|\band\b)\s*/i)
    .map(s => s.trim())
    .filter(Boolean);

  return parts.map(part => {
    const urlToken = part.match(/__URL_(\d+)__/);
    const repoUrl = urlToken ? urls[Number(urlToken[1])] : '';
    const name = part.replace(/__URL_\d+__/g, '').trim();

    let githubUser = '';
    if (repoUrl) {
      const ghMatch = repoUrl.match(/github\.com\/([^\/\s?#]+)/i);
      if (ghMatch) githubUser = ghMatch[1];
    }
    if (!githubUser && /^[A-Za-z0-9-]+$/.test(name)) {
      githubUser = name;
    }

    const avatarUrl = githubUser
      ? `https://github.com/${encodeURIComponent(githubUser)}.png?size=64`
      : '';

    return {
      name: name || githubUser || '未知作者',
      repoUrl: repoUrl || (githubUser ? `https://github.com/${githubUser}` : ''),
      githubUser,
      avatarUrl
    };
  });
}

// ===== 5. 解析文件头字段 =====
function parseMetaHeaders(text = '') {
  const pick = key => {
    const re = new RegExp(`^[ \\t]*#![ \\t]*${key}[ \\t]*=[ \\t]*(.+)$`, 'mi');
    const m = text.match(re);
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  };

  const name = pick('name');
  const desc = pick('desc');
  const rawCategory = pick('category');
  const rawAuthor = pick('author');
  const icon = pick('icon');

  return {
    name,
    desc,
    rawCategory,
    category: mapCategory(rawCategory),
    authors: parseAuthors(rawAuthor),
    icon: /^https?:\/\//i.test(icon) ? icon : ''
  };
}


function getDirPath(filePath = '') {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

function detectPlatformByExt(filePath = '') {
  const clean = filePath.toLowerCase().split('?')[0];
  if (clean.endsWith('.plugin')) return 'loon';
  if (clean.endsWith('.sgmodule')) return 'surge';
  if (clean.endsWith('.conf')) return 'qx';
  return null;
}

function matchQxExtraFolder(filePath = '') {
  const lower = filePath.toLowerCase();
  if (!lower.endsWith('.js')) return null;
  return QX_EXTRA_FOLDERS.find(f => lower.startsWith(f.prefix)) || null;
}


// ===== 抓取与生成 =====
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchRetry(url, opts = {}, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, opts);
      if (res.ok || res.status === 404) return res;
      last = new Error(`HTTP ${res.status} ${url}`);
    } catch (e) {
      last = e;
    }
    await sleep(600 * (i + 1));
  }
  throw last;
}

async function fetchTree() {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'bobo-hub-data-builder' };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  for (const branch of BRANCHES) {
    const url = `https://api.github.com/repos/${OWNER}/${REPO}/git/trees/${branch}?recursive=1`;
    const res = await fetchRetry(url, { headers });
    if (res.ok) {
      const data = await res.json();
      if (data.truncated) console.warn('警告：目录树被 GitHub 截断，部分文件可能缺失');
      return { branch, tree: data.tree || [] };
    }
  }
  throw new Error(`无法获取 ${OWNER}/${REPO} 的目录树`);
}

async function readPrevious() {
  try {
    const data = JSON.parse(await fs.readFile(OUT_FILE, 'utf8'));
    return Array.isArray(data.items) ? data : null;
  } catch {
    return null;
  }
}

async function pool(list, limit, worker) {
  const out = new Array(list.length);
  let next = 0, done = 0;
  async function run() {
    while (true) {
      const i = next++;
      if (i >= list.length) return;
      out[i] = await worker(list[i], i);
      done++;
      if (done % 100 === 0 || done === list.length) console.log(`  进度 ${done} / ${list.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, run));
  return out;
}

async function main() {
  const { branch, tree } = await fetchTree();
  console.log(`目录树获取成功：${OWNER}/${REPO}@${branch}，共 ${tree.length} 个节点`);

  const readmeMap = {};
  tree.forEach(node => {
    if (node.type !== 'blob') return;
    const lower = node.path.toLowerCase();
    if (lower === 'readme.md' || lower.endsWith('/readme.md')) {
      readmeMap[getDirPath(node.path).toLowerCase()] = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${branch}/${node.path}`;
    }
  });

  const files = tree.filter(node =>
    node.type === 'blob' && (detectPlatformByExt(node.path) !== null || matchQxExtraFolder(node.path) !== null)
  );
  console.log(`需要处理的文件：${files.length} 个`);

  const prev = await readPrevious();
  const prevByPath = new Map((prev?.items || []).map(it => [it.path, it]));
  let reused = 0, fetched = 0, failed = 0;

  const items = await pool(files, CONCURRENCY, async node => {
    const qxExtra = matchQxExtraFolder(node.path);
    const platform = qxExtra ? 'qx' : detectPlatformByExt(node.path);
    const rawUrl = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${branch}/${node.path}`;
    const fileName = node.path.split('/').pop();
    const readmeUrl = readmeMap[getDirPath(node.path).toLowerCase()] || '';
    const old = prevByPath.get(node.path);

    let meta = {
      name: qxExtra ? fileName.replace(/\.js$/i, '') : fileName,
      desc: '',
      rawCategory: '',
      category: qxExtra ? qxExtra.category : '其他',
      authors: [],
      icon: ''
    };
    const fromOld = o => ({ name: o.name, desc: o.desc, rawCategory: o.rawCategory, category: o.category, authors: o.authors, icon: o.icon, _rawDesc: true });

    if (old && old.sha === node.sha) {
      // 文件没变：直接沿用上次的解析结果，不重新下载
      meta = fromOld(old);
      reused++;
    } else {
      try {
        const res = await fetchRetry(rawUrl);
        if (res.ok) {
          const parsed = parseMetaHeaders(await res.text());
          meta = {
            ...parsed,
            name: parsed.name || meta.name,
            category: qxExtra ? qxExtra.category : parsed.category
          };
          fetched++;
        } else if (old) {
          meta = fromOld(old);
          failed++;
        }
      } catch {
        if (old) meta = fromOld(old);
        failed++;
      }
    }

    return {
      slug: `${SOURCE_ID}-${platform}-${node.path}`,
      sourceLabel: SOURCE_LABEL,
      platform,
      isJs: Boolean(qxExtra),
      category: meta.category,
      rawCategory: meta.rawCategory,
      name: meta.name,
      desc: meta._rawDesc ? meta.desc : (meta.desc || `${SOURCE_LABEL} · ${node.path}`),
      authors: meta.authors,
      icon: meta.icon,
      file: fileName,
      path: node.path,
      snippetRaw: rawUrl,
      readmeUrl,
      sha: node.sha
    };
  });

  console.log(`完成：沿用 ${reused}，重新下载 ${fetched}，失败 ${failed}`);

  if (!items.length) throw new Error('没有解析到任何条目，已中止，不覆盖 data.json');
  if (prev && items.length < prev.items.length * 0.5) {
    throw new Error(`条目数从 ${prev.items.length} 骤降到 ${items.length}，疑似异常，已中止，不覆盖 data.json`);
  }

  if (prev && JSON.stringify(prev.items) === JSON.stringify(items)) {
    console.log('内容没有变化，data.json 保持不变');
    return;
  }

  const lines = items.map(it => '    ' + JSON.stringify(it)).join(',\n');
  const out =
    `{\n  "generatedAt": ${JSON.stringify(new Date().toISOString())},\n` +
    `  "repo": ${JSON.stringify(`${OWNER}/${REPO}`)},\n  "branch": ${JSON.stringify(branch)},\n` +
    `  "count": ${items.length},\n  "items": [\n${lines}\n  ]\n}\n`;
  await fs.writeFile(OUT_FILE, out, 'utf8');
  console.log(`已写入 data.json（${items.length} 项）`);
}

main().catch(err => {
  console.error('生成失败：', err.message);
  process.exit(1);
});
