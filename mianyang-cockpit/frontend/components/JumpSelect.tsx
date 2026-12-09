'use client';

import { useRouter } from 'next/navigation';
import { MenuItem, Select } from '@mui/material';

/** 工具栏下拉直达:选中即跳到锚点(session/轮都在同一张表内,用 #hash 滚动)。 */
export function JumpSelect({
  label, value, options,
}: {
  label: string;
  value: string;
  options: { value: string; label: string; href: string }[];
}) {
  const router = useRouter();
  return (
    <Select
      size="small"
      displayEmpty
      value={value}
      onChange={(e) => {
        const hit = options.find((o) => o.value === e.target.value);
        if (hit) router.push(hit.href);
      }}
      sx={{ fontSize: 13, '& .MuiSelect-select': { py: 0.3 } }}
      renderValue={() => label}
    >
      {options.map((o) => (
        <MenuItem key={o.value} value={o.value} sx={{ fontSize: 13 }}>
          {o.label}
        </MenuItem>
      ))}
    </Select>
  );
}