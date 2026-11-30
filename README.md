# 퍼팅 분석기 (putting-app)

아이폰 슬로모 퍼팅 영상으로 볼 스피드를 재고 그린 거리로 환산하는 웹앱. 기준 문서는 `설계서.md`, 작업 규칙은 `CLAUDE.md`.

## 명령
- `npm install` — 처음 한 번
- `npm run dev` — 내 컴퓨터에서 실행
- `npm test` — 자동 테스트. `test-videos/` 안의 영상은 ffprobe 결과와 프레임 수·시각을 비교한다(ffprobe 필요)
- `npm run build` — 배포용 빌드

`main`에 푸시하면 GitHub Actions가 GitHub Pages로 자동 배포한다. 영상 파일은 저장소에 올리지 않는다.
