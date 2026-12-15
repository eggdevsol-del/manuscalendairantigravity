/**
 * Tattoi Flow: the component kit. Styles are in ./flow.css (loaded once by the app entry); every
 * rule sits under .tf-root and takes its colours from the wallpaper tokens, so all eight wallpapers
 * (six coloured, Dark and White) work without a component knowing which is on.
 *
 * Shell
 *   FlowHost       mount once around the routes of a router: Back, direction, scroll, sheets by address
 *   ToastHost      mount once at the root: draws toast() and undoPill()
 *   Wallpaper      the gradient and its two drifting lights
 *   FlowScreen     the scrolling column of a ported page; slides in by direction, returns to its scroll
 *   TopBar         Back, a title, the screen's own actions. No settings cog: Home carries the avatar
 *   useBack        close the top sheet, else step back in the app, else the role's landing
 *   NavProvider, useNav   the record behind useBack (FlowHost mounts it)
 *
 * Sheets
 *   FlowSheet      spring rise, grabber, drag down, scrim, Escape, focus trap and return, Back; stackable
 *   SheetFoot      the sticky foot for the slide bar
 *   useSheets, registerSheet, SheetHost   sheets named in the address (?sheet=quote&requestId=12: ids only)
 *   useSheet       inside a sheet: close it, set its title
 *
 * Confirming
 *   SlideBar       slide to confirm (or Enter/Space); busy and done states; never fires twice
 *   useConfirmed   Undo for real mutations: the action is held 8 seconds, then sent. See useConfirmed.ts
 *   toast, undoPill, dismissToast   one message at a time; a plain toast lets taps through
 *   flushHeld      send a held action now
 *
 * Values
 *   FillBar        the slider that is the bar: follows a sideways drag, ignores a tap
 *   Figure, Money, useNumberRoll   the one big thin figure; money from the shared formatter
 *   formatAud, formatAudShort, proposalMoney   A$ words and a quote's money, from shared/fees
 *   Ring, AvatarOrb, SplitBar
 *   ProposalPreview   the quote as the client sees it
 *
 * Controls
 *   Button, IconButton, Card, Chip, Chips, Toggle, Check, Stepper, TextField, Row, KV, SectionLabel,
 *   StatusDot, StatusLine, StatusChip, Steps, Notif, CopyButton, Icon
 *
 * Pictures
 *   Photo, Postcard, SittingBlock (a booking sized by its time), FreeBlock
 *
 * Scheduling (pure, no React)
 *   scheduling     free time, suggested starts, rhythms and fill estimates on the artist's hours, e.g.
 *                  scheduling.freeSlots(ctx, { minutes: 180 }). One namespace, so its day-key addDays
 *                  stays apart from design/calendarDays' addDays. See ./scheduling.ts
 *
 * FlowKitGallery shows every one of these, working, in the practice preview (index.html#kit).
 */
export { cx } from "./cx";
export { Icon, ICON_NAMES, type IconName, type IconProps } from "./icons";
export { prefersReducedMotion, useReducedMotion } from "./motion";
export { Wallpaper, type WallpaperProps } from "./Wallpaper";
export {
  Button,
  Card,
  Check,
  Chip,
  Chips,
  CopyButton,
  IconButton,
  KV,
  Notif,
  Row,
  SectionLabel,
  StatusChip,
  StatusDot,
  StatusLine,
  Stepper,
  Steps,
  TextField,
  Toggle,
  type ButtonProps,
  type CardProps,
  type CheckProps,
  type ChipOption,
  type ChipProps,
  type ChipsProps,
  type IconButtonProps,
  type RowProps,
  type SectionLabelProps,
  type StatusProps,
  type StepperProps,
  type StepsProps,
  type TextFieldProps,
  type ToggleProps,
  type Tone,
} from "./controls";
export {
  Figure,
  Money,
  useNumberRoll,
  type FigureProps,
  type MoneyProps,
} from "./Figure";
export {
  AvatarOrb,
  Ring,
  hueOf,
  initialsOf,
  type AvatarOrbProps,
  type AvatarRing,
  type RingProps,
  type RingTone,
} from "./Ring";
export { SplitBar, type SplitBarProps, type SplitPart } from "./SplitBar";
export {
  BLOCK_MIN_PX,
  BLOCK_PX_PER_HOUR,
  FreeBlock,
  Photo,
  Postcard,
  SittingBlock,
  blockHeight,
  sittingMoney,
  type FreeBlockProps,
  type PhotoProps,
  type PostcardProps,
  type SittingBlockProps,
  type SittingPay,
  type SittingState,
} from "./Photo";
export { FillBar, snapToStep, type FillBarProps } from "./FillBar";
export {
  ToastHost,
  dismissToast,
  toast,
  undoPill,
  TOAST_MS,
  UNDO_MS,
  type ToastEnd,
  type ToastOptions,
  type ToastTone,
  type UndoPillOptions,
} from "./Toast";
export {
  flushHeld,
  hasHeld,
  readableError,
  useConfirmed,
  type Confirmed,
  type ConfirmedOptions,
  type ConfirmedState,
} from "./useConfirmed";
export {
  FlowSheet,
  SheetFoot,
  SheetHost,
  registerSheet,
  useSheet,
  useSheets,
  type FlowSheetProps,
  type RoutedSheetProps,
  type SheetDefinition,
  type SheetParams,
  type Sheets,
} from "./Sheet";
export { closeTopSheet, type SheetCloseReason } from "./sheetStack";
export {
  SlideBar,
  type SlideBarHandle,
  type SlideBarProps,
  type SlideResult,
} from "./SlideBar";
export { NavProvider, useBack, useNav } from "./nav";
export type { Nav, NavDirection } from "./navContext";
export {
  FlowScreen,
  TopBar,
  type FlowScreenProps,
  type TopBarProps,
} from "./FlowScreen";
export { FlowHost } from "./FlowHost";
export {
  formatAud,
  formatAudShort,
  proposalMoney,
  type ProposalMoney,
} from "./money";
export { ProposalPreview, type ProposalPreviewProps } from "./ProposalPreview";
export { FlowKitGallery } from "./FlowKitGallery";
export * as scheduling from "./scheduling";
