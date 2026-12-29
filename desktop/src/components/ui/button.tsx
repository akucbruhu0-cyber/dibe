import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '~/lib/style'

const buttonVariants = cva(
	'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-display text-sm font-medium cursor-pointer transition-all duration-150 ease-snappy focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
	{
		variants: {
			variant: {
				default: 'bg-primary text-primary-foreground hover:-translate-y-px hover:bg-primary/85',
				dark: 'pill-dark hover:-translate-y-px',
				destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
				/** Recording now: the record button turns red once pressed, and nothing else is red. */
				live: 'bg-live text-white hover:bg-live/90',
				outline: 'border border-border bg-card text-foreground hover:bg-hover-fill',
				secondary: 'bg-card text-foreground shadow-hairline hover:-translate-y-px',
				ghost: 'hover:bg-hover-fill hover:text-accent-foreground',
				link: 'text-primary-strong underline-offset-4 hover:underline',
			},
			size: {
				default: 'h-11 px-4 py-2 text-sm',
				sm: 'h-9 px-3 text-sm',
				lg: 'h-12 px-8 text-lg',
				icon: 'h-10 w-10',
				iconSm: 'h-8 w-8',
			},
		},
		defaultVariants: {
			variant: 'default',
			size: 'default',
		},
	},
)

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
	asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild = false, ...props }, ref) => {
	const Comp = asChild ? Slot : 'button'
	return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />
})
Button.displayName = 'Button'

export { Button, buttonVariants }
