import { TogetherSession } from "@/components/together-session";
import { normalizeCode } from "@/lib/watch-session";

export default async function TogetherPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <TogetherSession code={normalizeCode(code)} />;
}
