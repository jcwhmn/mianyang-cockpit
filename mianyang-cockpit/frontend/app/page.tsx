import { Container, Typography } from '@mui/material';

/** W0 壳:项目列表页随 W3 落位;这里只证明 MUI + Next + 端口 3100 全链路可跑。 */
export default function Home() {
  return (
    <Container maxWidth="lg" sx={{ py: 6 }}>
      <Typography variant="h4">mianyang cockpit</Typography>
      <Typography variant="body1" sx={{ mt: 2 }}>
        pi 会话记录驾驶舱 · 原型 v0.1 开发中(后端 API 8090)
      </Typography>
    </Container>
  );
}
