import { Link } from '@tanstack/react-router'
import { Label } from '@/components/ui/label'
import { buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAuth } from '@/lib/use-auth'

export default function UserAuthCard() {
	const { userEmail } = useAuth()
	return (
		<>
			<Label>Your email</Label>
			<div className="flex flex-row gap-2">
				<Input
					type="text"
					className="grow"
					value={userEmail ?? 'loading...'}
					disabled
				/>
				<Link
					to="/profile/change-email"
					data-testid="change-email-link"
					className={buttonVariants({ variant: 'neutral' })}
				>
					Change
				</Link>
			</div>
			<Label>Your password</Label>
			<div className="flex flex-row gap-2">
				<Input type="text" className="grow" value="***************" disabled />

				<Link
					to="/profile/change-password"
					data-testid="change-password-link"
					className={buttonVariants({ variant: 'neutral' })}
				>
					Change
				</Link>
			</div>
		</>
	)
}
