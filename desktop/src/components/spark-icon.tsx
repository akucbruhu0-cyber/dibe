import { cn } from '~/lib/style'

const STAR = 'M12 0C13 7 17 11 24 12 17 13 13 17 12 24 11 17 7 13 0 12 7 11 11 7 12 0Z'

/**
 * The spark from the logo, DIBE's only AI icon: three four-pointed stars at 1, 0.5 and 0.3, always
 * in spark. A drop-in for a lucide icon (sized by className, `size-4` by default).
 */
export function SparkIcon({ className }: { className?: string }) {
	return (
		<svg aria-hidden viewBox="0 0 24 24" className={cn('size-4 shrink-0 fill-spark', className)}>
			<path d={STAR} transform="translate(0 9.5) scale(0.604)" />
			<path d={STAR} transform="translate(13.5 0.5) scale(0.302)" />
			<path d={STAR} transform="translate(18.5 10) scale(0.181)" />
		</svg>
	)
}
