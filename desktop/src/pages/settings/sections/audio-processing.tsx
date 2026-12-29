import { RotateCcw } from 'lucide-react'
import { m } from '~/paraglide/messages.js'
import { Input } from '~/components/ui/input'
import { Switch } from '~/components/ui/switch'
import { filtersOf, hasPreset, setPreset, type AudioPreset } from '~/lib/audio-processing'
import { ActionRow, SettingsField, SettingsGroup, SettingsNote, SettingsRow, rowControlClass, type SettingsViewModel } from './shared'

export function AudioProcessingSection({ vm }: { vm: SettingsViewModel }) {
	const { ffmpegOptions, setFfmpegOptions } = vm.preference
	const command = ffmpegOptions.custom_command
	const byHand = filtersOf(command) === null

	const preset = (key: AudioPreset, label: string, description: string) => (
		<SettingsRow label={label} description={description} clampDescription={false}>
			<Switch
				aria-label={label}
				checked={hasPreset(command, key)}
				disabled={byHand}
				onCheckedChange={(on) => setFfmpegOptions({ ...ffmpegOptions, custom_command: setPreset(command, key, on) })}
			/>
		</SettingsRow>
	)

	return (
		<div className="space-y-6">
			<SettingsGroup description={m.audioProcessingScope()}>
				<SettingsRow label={m.normalizeLoudness()} description={m.infoNormalizeLoudness()}>
					<Switch
						aria-label={m.normalizeLoudness()}
						checked={ffmpegOptions.normalize_loudness}
						onCheckedChange={(checked) => setFfmpegOptions({ ...ffmpegOptions, normalize_loudness: checked })}
					/>
				</SettingsRow>
				{preset('voices', m.audioPresetVoices(), m.audioPresetVoicesInfo())}
				{preset('hum', m.audioPresetHum(), m.audioPresetHumInfo())}
				{byHand && <SettingsNote>{m.customFfmpegCommandByHand()}</SettingsNote>}
			</SettingsGroup>
			<SettingsGroup>
				<SettingsField label={m.customFfmpegCommand()} description={m.customFfmpegCommandInfo()}>
					<Input
						// A command reads left to right in every language; the words shown while it is empty do not.
						dir={command ? 'ltr' : undefined}
						value={command ?? ''}
						onChange={(e) => setFfmpegOptions({ ...ffmpegOptions, custom_command: e.target.value || null })}
						placeholder={m.customFfmpegCommandEmpty()}
						aria-label={m.customFfmpegCommand()}
						type="text"
						className={`w-full ${rowControlClass}`}
					/>
				</SettingsField>
				<ActionRow
					label={m.resetAudioProcessing()}
					icon={<RotateCcw className="h-4 w-4" />}
					activateOnClick
					onClick={() => setFfmpegOptions({ normalize_loudness: false, custom_command: null })}
				/>
			</SettingsGroup>
		</div>
	)
}
