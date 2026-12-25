import Link from 'next/link';
import { Box, Container, Stack } from '@mui/material';

const links: Array<[string, string]> = [
  ['/', '项目'],
  ['/search', '搜索'],
  ['/stats', '统计'],
  ['/labels', 'label'],
  ['/tickets', '票'],
  ['/engine', '引擎'],
  ['/settings', '自动选型'],
];

/** 全局导航(设计文档 §5 路由表)。 */
export function Nav() {
  return (
    <Box sx={{ borderBottom: 1, borderColor: 'divider', bgcolor: 'grey.50' }}>
      <Container maxWidth="lg">
        <Stack direction="row" spacing={3} sx={{ py: 1 }}>
          {links.map(([href, label]) => (
            <Link key={href} href={href} style={{ color: 'inherit', textDecoration: 'none' }}>
              {label}
            </Link>
          ))}
        </Stack>
      </Container>
    </Box>
  );
}