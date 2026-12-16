import { redirect } from "@/i18n/routing";

export default async function SimulatorRedirectPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  redirect({ href: "/analytics?tab=simulator", locale });
}
