const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json({ limit: '10mb' }));

// 健康检查
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'wechat-draft-proxy' });
});

// 创建草稿接口 - 通过云托管开放接口调用，自动鉴权
app.post('/api/draft', async (req, res) => {
  try {
    const { title, content, digest, author, thumb_media_id } = req.body;

    if (!title || !content) {
      return res.status(400).json({ error: '缺少 title 或 content' });
    }

    // 通过云托管内部服务调用微信API
    // 开放接口服务会自动注入鉴权信息
    const response = await axios.post(
      'http://api.weixin.qq.com/cgi-bin/draft/add',
      {
        articles: [{
          title,
          author: author || '李折腾',
          content,
          digest: digest || '',
          thumb_media_id: thumb_media_id || '',
          content_source_url: '',
          need_open_comment: 0,
          only_fans_can_comment: 0
        }]
      },
      {
        headers: {
          'Content-Type': 'application/json'
        }
      }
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

// 测试token获取
app.get('/api/test-token', async (req, res) => {
  try {
    const response = await axios.get('http://api.weixin.qq.com/cgi-bin/getcallbackip');
    res.json(response.data);
  } catch (err) {
    res.status(500).json({ error: err.message, detail: err.response?.data });
  }
});

const port = process.env.PORT || 80;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
