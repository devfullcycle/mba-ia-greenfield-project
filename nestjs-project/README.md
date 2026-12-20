<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Video upload reference client

`scripts/upload-video.mjs` runs the whole video upload flow, standing in for the browser client in Phase 03:

1. `POST /videos/uploads`.
2. Presigned part URLs in batches of up to 100.
3. Parallel part uploads straight to the storage, retrying only the failed part.
4. `upload/complete`.
5. Polls `GET /videos/:public_id` until the video is `ready` or `failed`.

The file bytes never pass through the API: they go to the storage URLs (`http://localhost:9000`).

**Run it on the host, not in a container.** This is a deliberate exception to the "commands run inside the container" rule. The script is an external client like a browser, and the part URLs are signed for the public storage endpoint (`S3_PUBLIC_ENDPOINT=http://localhost:9000`), which only resolves from the host. It needs Node 20+ and has no dependencies.

Prerequisites: `docker compose up -d`, which includes `minio` and `video-worker`, and the API running (`docker compose exec nestjs-api npm run start:dev`).

```bash
# 1. Get an access token. The user must be confirmed; the API returns access_token.
curl -s -X POST http://localhost:3000/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"your-password"}'

# 2. Upload a video (.mp4 with H.264/AAC, or .webm with VP8/VP9/AV1 + Opus/Vorbis)
node scripts/upload-video.mjs --token <access_token> --file path/to/video.mp4

# Options: --api http://localhost:3000  --concurrency 4
#          --interrupt-part <n>  (demo: aborts the first attempt of part n mid-transfer;
#                                 only that part is sent again)
```

The script prints the `public_id`, the upload progress, the final status, the duration, the resolution and the codecs.

### Generating large test files

The `tmp/` folder is git-ignored. These commands use the FFmpeg inside the `video-worker` container:

```bash
# ~50 MB, 1080p H.264/AAC, 30 s
docker compose exec -w /home/node/app/tmp video-worker \
  ffmpeg -f lavfi -i testsrc2=size=1920x1080:rate=30:duration=30 -f lavfi -i sine=duration=30 \
  -c:v libx264 -preset veryfast -b:v 13M -maxrate 13M -bufsize 26M -pix_fmt yuv420p \
  -c:a aac -movflags +faststart sample-50mb.mp4

# ~10 GB: a 200 MB constant-bitrate segment repeated 50 times without re-encoding
docker compose exec -w /home/node/app/tmp video-worker \
  ffmpeg -f lavfi -i testsrc2=size=1920x1080:rate=30:duration=20 -f lavfi -i sine=duration=20 \
  -c:v libx264 -preset ultrafast -b:v 80M -minrate 80M -maxrate 80M -bufsize 80M \
  -x264-params nal-hrd=cbr -pix_fmt yuv420p -c:a aac segment-200mb.mp4
docker compose exec -w /home/node/app/tmp video-worker \
  ffmpeg -stream_loop 49 -i segment-200mb.mp4 -c copy sample-10gb.mp4

node scripts/upload-video.mjs --token <access_token> --file tmp/sample-10gb.mp4
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
