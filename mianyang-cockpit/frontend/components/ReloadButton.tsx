'use client';

import { Box } from '@mui/material';

/**
 * 刷新 = 整页 reload(效果同浏览器刷新:重新取数、展开收起;滚动位置由浏览器自己恢复)。
 * 不能用普通 <a href=当前URL>:同页查询参数不同时会被客户端路由接管成软导航,展开状态会留着。
 */
export function ReloadButton() {
  return (
    <Box component="button" type="button" onClick={() => window.location.reload()} sx={{ fontSize: 12, cursor: 'pointer' }}>
      刷新
    </Box>
  );
}