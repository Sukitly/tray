import { MailCheck } from "lucide-react";
import { cn } from "@/lib/utils";

export function TrayLogo({ className }: { className?: string }) {
  return (
    <MailCheck
      aria-hidden="true"
      className={cn("size-4 shrink-0 text-foreground", className)}
    />
  );
}
