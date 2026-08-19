const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json({ limit: '10mb' }));

// 健康检查
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'wechat-draft-proxy' });
});

// 创建草稿接口
app.post('/api/draft', async (req, res) => {
  try {
    const { title, content, digest, author } = req.body;

    if (!title || !content) {
      return res.status(400).json({ error: '缺少 title 或 content' });
    }

    // 云托管环境内调用微信API，自动鉴权，无需手动获取token
    const response = await axios.post(
      'https://api.weixin.qq.com/cgi-bin/draft/add',
      {
        articles: [{
          title,
          author: author || '李折腾',
          content,
          digest: digest || '',
          thumb_media_id: '',
          content_source_url: '',
          need_open_comment: 0,
          only_fans_can_comment: 0
        }]
      },
      {
        headers: { 'Content-Type': 'application/json' }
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

const port = process.env.PORT || 80;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
