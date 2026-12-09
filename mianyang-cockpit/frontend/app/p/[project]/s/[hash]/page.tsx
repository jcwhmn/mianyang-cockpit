import { redirect } from 'next/navigation';

/** 旧的单会话页:项目页已是跨会话时间线,这里只做跳转(session 下拉/重启线锚点都在那张表里)。 */
export default async function SessionRedirect({
  params,
}: {
  params: Promise<{ project: string; hash: string }>;
}) {
  const { project, hash } = await params;
  redirect(`/p/${project}?all=1#session-${hash}`);
}