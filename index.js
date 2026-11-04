const express = require('express');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json({ limit: '10mb' }));

// ===== 多公众号支持 =====
// account 短名 -> 凭据。默认号沿用原环境变量；新增号用 _2 后缀环境变量。
const ACCOUNTS = {
  '1': { appid: process.env.WX_APPID,   secret: process.env.WX_SECRET, thumbEnv: 'DEFAULT_THUMB' },
  'wenli': { appid: process.env.WX_APPID_2, secret: process.env.WX_SECRET_2, thumbEnv: 'DEFAULT_THUMB_WENLI' },
};

function resolveAccount(reqBody, reqQuery) {
  const name = (reqBody && reqBody.account) || (reqQuery && reqQuery.account) || '1';
  const acc = ACCOUNTS[name];
  if (!acc || !acc.appid || !acc.secret) return null;
  return { name, ...acc };
}

// 每号独立 token 缓存（7200s 有效，留余量）
const tokenCache = {};
async function getToken(acc) {
  const hit = tokenCache[acc.name];
  if (hit && hit.expires > Date.now()) return hit.token;
  const tokenRes = await axios.get('http://api.weixin.qq.com/cgi-bin/token', {
    params: { grant_type: 'client_credential', appid: acc.appid, secret: acc.secret }
  });
  if (!tokenRes.data.access_token) {
    throw new Error('获取token失败(' + acc.name + '): ' + JSON.stringify(tokenRes.data));
  }
  tokenCache[acc.name] = { token: tokenRes.data.access_token, expires: Date.now() + 6900 * 1000 };
  return tokenCache[acc.name].token;
}

// 每号独立默认封面
const thumbStore = {};
function getThumb(acc) { return thumbStore[acc.name] || process.env[acc.thumbEnv] || ''; }
function setThumb(acc, mediaId) { thumbStore[acc.name] = mediaId; }

// 把一篇输入整理成 draft/add 需要的 article 结构
function buildArticle(a, acc) {
  return {
    title: a.title,
    author: a.author || '李折腾',
    content: a.content,
    digest: a.digest || '',
    thumb_media_id: a.thumb_media_id || getThumb(acc),
    content_source_url: '',
    need_open_comment: 0,
    only_fans_can_comment: 0
  };
}

// 从请求体提取 articles 数组（兼容单篇旧格式）
function extractArticles(body, acc) {
  if (Array.isArray(body.articles) && body.articles.length > 0) {
    return body.articles.map(x => buildArticle(x, acc));
  }
  // 旧格式：单篇
  const { title, content, digest, author, thumb_media_id } = body;
  if (!title || !content) return null;
  return [buildArticle({ title, content, digest, author, thumb_media_id }, acc)];
}

// 健康检查
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'wechat-draft-proxy',
    support_multi: true,
    accounts: Object.entries(ACCOUNTS).map(([name, a]) => ({
      name,
      configured: !!(a.appid && a.secret),
      has_thumb: !!thumbStore[name]
    }))
  });
});

// 上传默认封面图（自动生成一张纯色图上传）
app.get('/api/init-thumb', async (req, res) => {
  try {
    const acc = resolveAccount({}, req.query);
    if (!acc) return res.status(400).json({ error: '账号未配置：' + (req.query.account || '1') });
    // 生成一张900x383的灰色BMP图片（最小体积）
    // BMP格式简单，不需要外部依赖
    const width = 900, height = 383;
    const rowSize = Math.ceil((width * 3) / 4) * 4;
    const pixelDataSize = rowSize * height;
    const fileSize = 54 + pixelDataSize;
    const buffer = Buffer.alloc(fileSize);
    // BMP文件头
    buffer.write('BM', 0);
    buffer.writeUInt32LE(fileSize, 2);
    buffer.writeUInt32LE(54, 10);
    // DIB头
    buffer.writeUInt32LE(40, 14);
    buffer.writeInt32LE(width, 18);
    buffer.writeInt32LE(height, 22);
    buffer.writeUInt16LE(1, 26);
    buffer.writeUInt16LE(24, 28);
    buffer.writeUInt32LE(pixelDataSize, 34);
    // 填充灰色像素 (R=240, G=240, B=240)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const offset = 54 + y * rowSize + x * 3;
        buffer[offset] = 240;     // B
        buffer[offset + 1] = 240; // G
        buffer[offset + 2] = 240; // R
      }
    }
    const jpegBuffer = buffer;

    // 上传到微信素材库
    const FormData = require('form-data');
    const form = new FormData();
    form.append('media', jpegBuffer, {
      filename: 'default-thumb.jpg',
      contentType: 'image/jpeg'
    });

    const token = await getToken(acc);
    const uploadRes = await axios.post(
      `http://api.weixin.qq.com/cgi-bin/material/add_material?access_token=${token}&type=image`,
      form,
      { headers: form.getHeaders() }
    );

    if (uploadRes.data.media_id) {
      setThumb(acc, uploadRes.data.media_id);
      res.json({
        success: true,
        media_id: getThumb(acc),
        message: '默认封面上传成功，现在可以创建草稿了'
      });
    } else {
      res.status(500).json({ error: '上传失败', detail: uploadRes.data });
    }
  } catch (err) {
    res.status(500).json({ error: err.message, detail: err.response?.data });
  }
});

// 创建草稿（支持多篇：头条+次条一次提交，生成一条多图文草稿记录）
app.post('/api/draft', async (req, res) => {
  try {
    const acc = resolveAccount(req.body, req.query);
    if (!acc) return res.status(400).json({ error: '账号未配置：' + (req.body.account || '1') });
    const articles = extractArticles(req.body, acc);
    if (!articles || articles.length === 0) {
      return res.status(400).json({
        error: '缺少文章。请传 articles 数组（多篇）或 title/content（单篇）'
      });
    }
    if (articles.length > 8) {
      return res.status(400).json({ error: '一次最多 8 篇文章' });
    }
    for (const a of articles) {
      if (!a.title || !a.content) {
        return res.status(400).json({ error: '每篇文章都需要 title 和 content' });
      }
    }
    if (!getThumb(acc) && articles.some(a => !a.thumb_media_id)) {
      return res.status(400).json({
        error: '没有封面图。请先访问 /api/init-thumb 上传默认封面'
      });
    }

    const token = await getToken(acc);
    const response = await axios.post(
      `http://api.weixin.qq.com/cgi-bin/draft/add?access_token=${token}`,
      { articles },
      { headers: { 'Content-Type': 'application/json' } }
    );

    if (response.data.media_id) {
      res.json({
        success: true,
        media_id: response.data.media_id,
        article_count: articles.length
      });
    } else {
      res.status(500).json({ success: false, error: response.data });
    }
  } catch (err) {
    res.status(500).json({ error: err.message, detail: err.response?.data });
  }
});

// 列出最近草稿（验证/管理用，最多20条）
app.get('/api/drafts', async (req, res) => {
  try {
    const acc = resolveAccount({}, req.query);
    if (!acc) return res.status(400).json({ error: '账号未配置：' + (req.query.account || '1') });
    const token = await getToken(acc);
    const response = await axios.post(
      `http://api.weixin.qq.com/cgi-bin/draft/batchget?access_token=${token}`,
      { offset: 0, count: 20, no_content: 1 },
      { headers: { 'Content-Type': 'application/json' } }
    );
    const items = (response.data.item || []).map(it => ({
      media_id: it.media_id,
      article_count: (it.content && it.content.news_item) ? it.content.news_item.length : 0,
      titles: (it.content && it.content.news_item) ? it.content.news_item.map(n => n.title) : [],
      update_time: it.update_time
    }));
    res.json({ success: true, total_count: response.data.total_count, items });
  } catch (err) {
    res.status(500).json({ error: err.message, detail: err.response?.data });
  }
});

// 删除草稿（清理测试草稿用）
app.post('/api/draft-delete', async (req, res) => {
  try {
    const acc = resolveAccount(req.body, req.query);
    if (!acc) return res.status(400).json({ error: '账号未配置：' + (req.body.account || '1') });
    const { media_id } = req.body;
    if (!media_id) {
      return res.status(400).json({ error: '缺少 media_id' });
    }
    const token = await getToken(acc);
    const response = await axios.post(
      `http://api.weixin.qq.com/cgi-bin/draft/delete?access_token=${token}`,
      { media_id },
      { headers: { 'Content-Type': 'application/json' } }
    );
    res.json({ success: response.data.errcode === 0, detail: response.data });
  } catch (err) {
    res.status(500).json({ error: err.message, detail: err.response?.data });
  }
});

const port = process.env.PORT || 80;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
