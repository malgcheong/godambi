// 개발용 가짜 데몬. 실제 데몬(47600)과 같은 모양의 메시지를 흘려 준다.
//
//   node mock/mock-daemon.mjs            → ws://127.0.0.1:47610
//   MOCK_PORT=47611 node mock/mock-daemon.mjs
//
// 접속 주소 뒤에 ?scenario= 를 붙이면 장면을 고를 수 있다(접속마다 따로 돈다).
//   cycle(기본) 네 명이 시간차를 두고 모든 상태를 차례로 돈다
//   work        모두 일하는 중(답변, 읽기, 생각, 명령 실행)
//   mixed       승인 대기, 실패, 한가함, 꺼짐이 한 화면에
//   alarm       걸어가다가 승인 대기와 실패가 걸린다
//   walk        책상, 책장, 러그 사이를 계속 오간다(걷는 모습 확인용)
//   onewalk     한 명만 책상과 러그 사이를 오가고 나머지는 잔다
//   solo        한 명(팀장)만 있고 꺼져 있다(소파에서 잠)
//   chatty      네 명이 책상에서 동시에 길게 말한다(말풍선 겹침 확인용)
//   rest        모두 꺼짐(소파에서 잠)
//   idle        모두 한가함(러그 위)
//   handoff     첫 사람이 마지막 사람에게 일을 넘기고 결과를 돌려받는다(걸어가는 모습 확인용)

import { readFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { attach, configure } from './demo-core.mjs';

const PORT = Number(process.env.MOCK_PORT ?? 47610);
configure({
  env: process.env,
  members: process.env.MOCK_MEMBERS ? JSON.parse(readFileSync(process.env.MOCK_MEMBERS, 'utf8')) : null,
});

const server = new WebSocketServer({ host: '127.0.0.1', port: PORT });

server.on('connection', (socket, request) => {
  const url = new URL(request.url ?? '/', 'ws://127.0.0.1');
  const scenario = url.searchParams.get('scenario') ?? 'cycle';
  const session = attach(socket, scenario);
  console.log(`[mock] 접속 (장면: ${scenario})`);
  socket.on('message', (data) => session.message(String(data)));
  socket.on('close', () => {
    session.close();
    console.log('[mock] 접속 끊김');
  });
});

server.on('listening', () => console.log(`[mock] ws://127.0.0.1:${PORT} 에서 기다리는 중`));
server.on('error', (error) => {
  console.error(`[mock] 시작하지 못했습니다: ${error.message}`);
  process.exit(1);
});
