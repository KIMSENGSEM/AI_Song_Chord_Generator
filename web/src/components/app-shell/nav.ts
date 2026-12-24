import { LayoutDashboard, Upload, Music, FileMusic, ScanText, Star, Settings, User, type LucideIcon } from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon };

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/upload", label: "Upload Song", icon: Upload },
  { href: "/songs", label: "My Songs", icon: Music },
  { href: "/sheets", label: "Chord Sheets", icon: FileMusic },
  { href: "/import", label: "Image Import", icon: ScanText },
  { href: "/favorites", label: "Favorites", icon: Star },
];

export const NAV_FOOTER: NavItem[] = [
  { href: "/settings", label: "Settings", icon: Settings },
  { href: "/profile", label: "Profile", icon: User },
];
