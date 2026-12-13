// Inicialización S3 del stack DEV (intent 006): crea el bucket y/o espeja
// las fotos del staging a claves img/p/... Modos por S3_INIT_MODE:
//   create  -> crea el bucket si no existe y termina
//   mirror  -> sube todos los ficheros de PHOTOS_ROOT conservando la ruta
// Nunca imprime credenciales.
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { CreateBucketCommand, ListBucketsCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

const mode = process.env.S3_INIT_MODE ?? 'create';
const bucket = process.env.MEDIA_S3_BUCKET ?? 'ideal-casa-media';
const client = new S3Client({
  endpoint: process.env.MEDIA_S3_ENDPOINT ?? 'http://garage:3900',
  region: process.env.MEDIA_S3_REGION ?? 'garage',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.MEDIA_S3_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.MEDIA_S3_SECRET_ACCESS_KEY ?? '',
  },
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForS3() {
  for (let attempt = 1; attempt <= 60; attempt += 1) {
    try {
      await client.send(new ListBucketsCommand({}));
      console.log(`S3 listo en el intento ${attempt}`);
      return;
    } catch {
      if (attempt === 60) throw new Error('S3 no responde tras 120s');
      await sleep(2000);
    }
  }
}

async function createBucket() {
  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
    console.log(`bucket ${bucket} creado`);
  } catch (error) {
    if (['BucketAlreadyOwnedByYou', 'BucketAlreadyExists'].includes(error.name)) {
      console.log(`bucket ${bucket} ya existe`);
    } else {
      throw error;
    }
  }
}

const CONTENT_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

async function collectFiles(root, dir, out) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await collectFiles(root, full, out);
    else if (entry.isFile()) out.push(full);
  }
}

async function mirror() {
  const root = process.env.PHOTOS_ROOT ?? '/photos/img';
  const files = [];
  await collectFiles(root, root, files);
  console.log(`ficheros a espejar: ${files.length} desde ${root}`);
  let done = 0;
  const concurrency = 8;
  async function worker() {
    while (files.length) {
      const file = files.pop();
      const rel = path.relative(root, file).split(path.sep).join('/');
      const info = await stat(file);
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: `img/${rel}`,
        Body: createReadStream(file),
        ContentLength: info.size,
        ContentType: CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      }));
      done += 1;
      if (done % 1000 === 0) console.log(`subidos ${done}`);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  let count = 0;
  let token;
  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'img/', ContinuationToken: token }));
    count += (page.Contents ?? []).length;
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  console.log(`objetos img/ en bucket: ${count}`);
}

await waitForS3();
if (mode === 'create' || mode === 'all') await createBucket();
if (mode === 'mirror' || mode === 'all') await mirror();
console.log(`s3-init (${mode}) terminado`);
