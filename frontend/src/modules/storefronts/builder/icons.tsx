/** Icons for the builder's blocks (the template names them) and for the template's own icon
 *  choices ("i:<name>"). An unknown name gets a plain square. */
import {
  Award, BadgePercent, ChartNoAxesColumn, Check, CircleHelp, Clock, Coins, CreditCard, Gift, Globe, Grid2x2, Heading, Headphones,
  Heart, Image, Infinity as InfinityIcon, LayoutPanelLeft, Layers, Leaf, List, ListOrdered, Lock, Mail, Map, Megaphone, MessageCircle,
  MousePointerClick, PanelBottom, PanelTop, Phone, Pilcrow, Plane, Play, QrCode, Quote, Search, SeparatorHorizontal, Shield, Signal,
  Smartphone, Smile, Sparkles, SquareDashed, Star, Tag, Timer, UserRound, Wifi, Zap, type LucideIcon,
} from "lucide-react";

const BLOCKS: Record<string, LucideIcon> = {
  megaphone: Megaphone, "panel-top": PanelTop, "panel-bottom": PanelBottom, sparkles: Sparkles, heading: Heading, pilcrow: Pilcrow,
  image: Image, "layout-panel-left": LayoutPanelLeft, play: Play, "mouse-pointer-click": MousePointerClick,
  "separator-horizontal": SeparatorHorizontal, search: Search, globe: Globe, map: Map, "credit-card": CreditCard, layers: Layers,
  "badge-percent": BadgePercent, coins: Coins, "user-round": UserRound, list: List, smartphone: Smartphone, "grid-2x2": Grid2x2,
  "list-ordered": ListOrdered, "chart-no-axes-column": ChartNoAxesColumn, quote: Quote, "circle-help": CircleHelp, award: Award,
  timer: Timer, mail: Mail,
};
const CHOICES: Record<string, LucideIcon> = {
  bolt: Zap, check: Check, globe: Globe, shield: Shield, phone: Phone, wifi: Wifi, clock: Clock, star: Star, heart: Heart, gift: Gift,
  tag: Tag, lock: Lock, support: Headphones, plane: Plane, map: Map, card: CreditCard, leaf: Leaf, sparkles: Sparkles,
  chat: MessageCircle, qr: QrCode, signal: Signal, infinity: InfinityIcon, coins: Coins, smile: Smile,
};

export function BlockIcon({ name, className }: { name?: string | null; className?: string }) {
  const I = name?.startsWith("i:") ? CHOICES[name.slice(2)] : name ? BLOCKS[name] : undefined;
  const C = I ?? SquareDashed;
  return <C className={className} />;
}
