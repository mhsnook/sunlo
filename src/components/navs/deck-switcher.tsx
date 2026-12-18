import type { CSSProperties } from 'react'
import { Link } from '@tanstack/react-router'
import {
	ChevronsUpDown,
	Globe,
	Home,
	Plus,
	Users,
	WalletCards,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from '@/components/ui/sidebar'
import { useDecks, useDeckCardStatsByLang } from '@/features/deck/hooks'
import { useAuth } from '@/lib/use-auth'
import { useLanguagesSortedByLearners } from '@/features/languages/hooks'
import languages from '@/lib/languages'

const useDeckMenuData = () => {
	const { data } = useDecks()
	const statsByLang = useDeckCardStatsByLang()
	if (!data) return null

	return (data ?? [])
		.filter((deck) => !deck.archived)
		.map((deck) => {
			const stats = statsByLang[deck.lang]
			return {
				lang: deck.lang,
				name: languages[deck.lang],
				to: `/learn/$lang`,
				badge: (stats?.cards_active ?? 0) + (stats?.cards_learned ?? 0),
				params: { lang: deck.lang },
			}
		})
}

const sizeStyles: CSSProperties = { height: 48, width: '100%' }

export function DeckSwitcher({ lang }: { lang?: string }) {
	const { isAuth } = useAuth()

	if (!isAuth) {
		return <LanguageBrowser lang={lang} />
	}

	return <AuthenticatedDeckSwitcher lang={lang} />
}

function AuthenticatedDeckSwitcher({ lang }: { lang?: string }) {
	const { isMobile, setClosedMobile } = useSidebar()
	const deckMenuData = useDeckMenuData()
	const languageName = lang ? languages[lang] : null

	return (
		<SidebarMenu>
			<SidebarMenuItem>
				{deckMenuData === undefined ? (
					<div style={sizeStyles} />
				) : (
					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<SidebarMenuButton
									data-testid="deck-switcher-button"
									size="lg"
									className="data-[popup-open]:bg-sidebar-accent data-[popup-open]:text-sidebar-accent-foreground rounded-xl shadow"
								/>
							}
						>
							<div className="bg-primary rounded-squircle text-primary-foreground flex aspect-square size-8 items-center justify-center rounded-xl">
								<WalletCards />
							</div>
							<div className="grid flex-1 text-start text-sm leading-tight">
								<span className="truncate font-semibold">
									{languageName ?? 'Choose a deck'}
								</span>
							</div>
							<ChevronsUpDown className="ms-auto" />
						</DropdownMenuTrigger>
						<DropdownMenuContent
							className="w-(--anchor-width) min-w-56 rounded-lg"
							align="start"
							side={isMobile ? 'bottom' : 'right'}
							sideOffset={4}
						>
							<DropdownMenuLabel className="text-muted-foreground text-xs">
								Decks
							</DropdownMenuLabel>
							{deckMenuData?.map((deck) => (
								<DropdownMenuItem
									key={deck.name}
									className="cursor-pointer justify-between gap-2 p-2"
									render={
										<Link
											to="/learn/$lang"
											params={{ lang: deck.lang }}
											onClick={setClosedMobile}
										/>
									}
								>
									{deck.name}
									<Badge variant="outline">{deck.badge} phrases</Badge>
								</DropdownMenuItem>
							))}
							<DropdownMenuSeparator />
							<DropdownMenuItem
								className="cursor-pointer gap-2 p-2"
								render={
									<Link
										to="/learn"
										data-testid="all-decks-link"
										onClick={setClosedMobile}
									/>
								}
							>
								<div className="bg-background flex size-6 items-center justify-center rounded border">
									<Home />
								</div>
								<div className="text-muted-foreground font-medium">
									All decks
								</div>
							</DropdownMenuItem>
							<DropdownMenuItem
								data-testid="new-deck-menu-item"
								className="cursor-pointer gap-2 p-2"
								render={<Link to="/learn/add-deck" onClick={setClosedMobile} />}
							>
								<div className="bg-background flex size-6 items-center justify-center rounded border">
									<Plus />
								</div>
								<div className="text-muted-foreground font-medium">
									New deck
								</div>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</SidebarMenuItem>
		</SidebarMenu>
	)
}

function LanguageBrowser({ lang }: { lang?: string }) {
	const { isMobile, setClosedMobile } = useSidebar()
	const { data: allLanguages } = useLanguagesSortedByLearners()
	const languageName = lang ? languages[lang] : null

	const topLanguages = allLanguages?.slice(0, 10) ?? []
	const otherLanguages = allLanguages?.slice(10) ?? []

	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<SidebarMenuButton
								data-testid="language-browser-button"
								size="lg"
								className="data-[popup-open]:bg-sidebar-accent data-[popup-open]:text-sidebar-accent-foreground rounded-xl shadow"
							/>
						}
					>
						<div className="bg-primary-foresoft text-sidebar-primary-foreground rounded-squircle flex aspect-square size-8 items-center justify-center rounded-xl">
							<Globe />
						</div>
						<div className="grid flex-1 text-start text-sm leading-tight">
							<span className="truncate font-semibold">
								{languageName ?? 'Browse a language'}
							</span>
						</div>
						<ChevronsUpDown className="ms-auto" />
					</DropdownMenuTrigger>
					<DropdownMenuContent
						data-testid="language-browser-menu"
						className="max-h-[60vh] w-(--anchor-width) min-w-56 overflow-y-auto rounded-lg"
						align="start"
						side={isMobile ? 'bottom' : 'right'}
						sideOffset={4}
					>
						<DropdownMenuLabel className="text-muted-foreground text-xs">
							Popular Languages
						</DropdownMenuLabel>
						{topLanguages.map((langItem) => (
							<DropdownMenuItem
								key={langItem.lang}
								data-key={langItem.lang}
								className="cursor-pointer justify-between gap-2 p-2"
								render={
									<Link
										to="/learn/$lang/feed"
										params={{ lang: langItem.lang }}
										onClick={setClosedMobile}
									/>
								}
							>
								{langItem.name}
								<Badge
									variant="outline"
									className="gap-1"
									data-testid="learner-count"
									data-key={langItem.learners}
								>
									<Users className="size-3" />
									{langItem.learners.toLocaleString()}
								</Badge>
							</DropdownMenuItem>
						))}
						{otherLanguages.length > 0 && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuLabel className="text-muted-foreground text-xs">
									All Languages
								</DropdownMenuLabel>
								{otherLanguages.map((langItem) => (
									<DropdownMenuItem
										key={langItem.lang}
										data-key={langItem.lang}
										className="cursor-pointer justify-between gap-2 p-2"
										render={
											<Link
												to="/learn/$lang/feed"
												params={{ lang: langItem.lang }}
												onClick={setClosedMobile}
											/>
										}
									>
										{langItem.name}
										<Badge
											variant="outline"
											className="gap-1"
											data-testid="learner-count"
											data-key={langItem.learners}
										>
											<Users className="size-3" />
											{langItem.learners.toLocaleString()}
										</Badge>
									</DropdownMenuItem>
								))}
							</>
						)}
						<DropdownMenuSeparator />
						<DropdownMenuItem
							className="cursor-pointer gap-2 p-2"
							render={<Link to="/browse" onClick={setClosedMobile} />}
						>
							<div className="bg-background flex size-6 items-center justify-center rounded border">
								<Home />
							</div>
							<div className="text-muted-foreground font-medium">
								Browse all
							</div>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</SidebarMenuItem>
		</SidebarMenu>
	)
}
