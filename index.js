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
    // 生成一个最小的JPEG图片（灰色1x1像素，base64）
    // 这是合法的JPEG文件头+数据
    const jpegBuffer = Buffer.from(
      '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYI4Q/SFhSRFJiY3OEk6MzM1FicnSTk6OzwcDSlqS0xNTU5PSltcXV5fVWZnaGlqa2xtbm9jdHV2d3h5ent8fX5/cRAAICAQIEBAMEBQYHBwYFNQEAAhEDITESBEFRYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vHy8/T19vf4+fr/2gAMAwEAAhEDEQA/AD8//9k=',
      'base64'
    );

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
