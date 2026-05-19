require('dotenv').config();
const express = require('express');
const multer = require('multer');
const Minio = require('minio');
const path = require('path');

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 256 * 1024 * 1024 } });

const minioClient = new Minio.Client({
  endPoint:  process.env.S3_ENDPOINT,
  useSSL:    process.env.S3_USE_SSL === 'true',
  accessKey: process.env.S3_ACCESS_KEY,
  secretKey: process.env.S3_SECRET_KEY,
  region:    process.env.S3_REGION || 'us-east-1',
  pathStyle: true,
});

const BUCKET         = process.env.S3_BUCKET;
const PUBLIC_ENDPOINT = process.env.PUBLIC_ENDPOINT;

app.use(express.json());
app.use(express.static('public'));

// ── Upload & return public URL in one response ──────────────
app.post('/api/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  const ext        = path.extname(req.file.originalname);
  const objectName = `uploads/${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`;

  try {
    await minioClient.putObject(BUCKET, objectName, req.file.buffer, req.file.size, {
      'Content-Type': req.file.mimetype,
    });

    // Generate presigned URL from the same connection (file guaranteed to exist here)
    const presigned = await minioClient.presignedGetObject(BUCKET, objectName, 7 * 24 * 60 * 60);

    // Replace internal endpoint host with public endpoint
    const urlObj = new URL(presigned);
    const pubObj = new URL(PUBLIC_ENDPOINT);
    urlObj.host     = pubObj.host;
    urlObj.protocol = pubObj.protocol;

    res.json({
      object_name:  objectName,
      content_type: req.file.mimetype,
      size:         req.file.size,
      original_name: req.file.originalname,
      url:          urlObj.toString(),
    });
  } catch (err) {
    console.error('[UPLOAD ERROR]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── List uploaded objects ────────────────────────────────────
app.get('/api/files', async (req, res) => {
  const files = [];
  try {
    const stream = minioClient.listObjects(BUCKET, 'uploads/', true);
    stream.on('data', obj => files.push(obj));
    stream.on('end', async () => {
      // Generate presigned URL for each file
      const withUrls = await Promise.all(files.map(async obj => {
        const presigned = await minioClient.presignedGetObject(BUCKET, obj.name, 7 * 24 * 60 * 60);
        const urlObj = new URL(presigned);
        const pubObj = new URL(PUBLIC_ENDPOINT);
        urlObj.host     = pubObj.host;
        urlObj.protocol = pubObj.protocol;
        return {
          object_name: obj.name,
          size:        obj.size,
          last_modified: obj.lastModified,
          url:         urlObj.toString(),
        };
      }));
      res.json(withUrls.sort((a, b) => new Date(b.last_modified) - new Date(a.last_modified)));
    });
    stream.on('error', err => res.status(500).json({ error: err.message }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Delete object ─────────────────────────────────────────────
app.delete('/api/files', async (req, res) => {
  const { key } = req.query;
  if (!key) return res.status(400).json({ error: 'key required' });
  try {
    await minioClient.removeObject(BUCKET, key);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3456;
app.listen(PORT, () => {
  console.log(`\n🚀 demo-s3 running at http://localhost:${PORT}`);
  console.log(`   Bucket: ${BUCKET} @ ${PUBLIC_ENDPOINT}\n`);
});
