const express = require('express');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json({ limit: '10mb' }));

// 存储默认thumb_media_id
let defaultThumbMediaId = process.env.DEFAULT_THUMB || '';

// 健康检查
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'wechat-draft-proxy',
    has_thumb: !!defaultThumbMediaId
  });
});

// 上传默认封面图（自动生成一张纯色图上传）
app.get('/api/init-thumb', async (req, res) => {
  try {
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

    const tokenRes = await axios.get('http://api.weixin.qq.com/cgi-bin/token', {
      params: {
        grant_type: 'client_credential',
        appid: process.env.WX_APPID,
        secret: process.env.WX_SECRET
      }
    });

    if (!tokenRes.data.access_token) {
      return res.status(500).json({ error: '获取token失败', detail: tokenRes.data });
    }

    const uploadRes = await axios.post(
      `http://api.weixin.qq.com/cgi-bin/material/add_material?access_token=${tokenRes.data.access_token}&type=image`,
      form,
      { headers: form.getHeaders() }
    );

    if (uploadRes.data.media_id) {
      defaultThumbMediaId = uploadRes.data.media_id;
      res.json({
        success: true,
        media_id: defaultThumbMediaId,
        message: '默认封面上传成功，现在可以创建草稿了'
      });
    } else {
      res.status(500).json({ error: '上传失败', detail: uploadRes.data });
    }
  } catch (err) {
    res.status(500).json({ error: err.message, detail: err.response?.data });
  }
});

// 创建草稿接口
app.post('/api/draft', async (req, res) => {
  try {
    const { title, content, digest, author, thumb_media_id } = req.body;

    if (!title || !content) {
      return res.status(400).json({ error: '缺少 title 或 content' });
    }

    const thumbId = thumb_media_id || defaultThumbMediaId;
    if (!thumbId) {
      return res.status(400).json({
        error: '没有封面图。请先访问 /api/init-thumb 上传默认封面'
      });
    }

    const tokenRes = await axios.get('http://api.weixin.qq.com/cgi-bin/token', {
      params: {
        grant_type: 'client_credential',
        appid: process.env.WX_APPID,
        secret: process.env.WX_SECRET
      }
    });

    if (!tokenRes.data.access_token) {
      return res.status(500).json({ error: '获取token失败' });
    }

    const response = await axios.post(
      `http://api.weixin.qq.com/cgi-bin/draft/add?access_token=${tokenRes.data.access_token}`,
      {
        articles: [{
          title,
          author: author || '李折腾',
          content,
          digest: digest || '',
          thumb_media_id: thumbId,
          content_source_url: '',
          need_open_comment: 0,
          only_fans_can_comment: 0
        }]
      },
      { headers: { 'Content-Type': 'application/json' } }
    );

    if (response.data.media_id) {
      res.json({ success: true, media_id: response.data.media_id });
    } else {
      res.status(500).json({ success: false, error: response.data });
    }
  } catch (err) {
    res.status(500).json({ error: err.message, detail: err.response?.data });
  }
});

const port = process.env.PORT || 80;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
