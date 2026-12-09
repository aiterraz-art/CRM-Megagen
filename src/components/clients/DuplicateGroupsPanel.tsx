import type { DuplicateClientGroup } from '../../utils/clientDuplicates';
import { formatDuplicateReasonLabel } from './clientHelpers';

type DuplicateGroupsPanelProps = {
    duplicateGroups: DuplicateClientGroup[];
    canMerge: boolean;
    mergingGroupId: string | null;
    onMerge: (groupId: string) => void;
};

/** Grupos de fichas duplicadas detectadas en la cartera, con la opcion de fusionarlas. */
const DuplicateGroupsPanel = ({ duplicateGroups, canMerge, mergingGroupId, onMerge }: DuplicateGroupsPanelProps) => (
    <div className="bg-amber-50 border border-amber-200 rounded-3xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
            <div>
                <h3 className="text-lg font-black text-amber-900">Duplicados detectados</h3>
                <p className="text-sm text-amber-800">
                    Se detectaron {duplicateGroups.length} grupo(s): mismo RUT o, en fichas sin RUT, mismo nombre y otro dato en común. La fusión conserva una ficha principal y mueve el historial.
                </p>
            </div>
        </div>
        <div className="space-y-3">
            {duplicateGroups.slice(0, 8).map((group) => (
                <div key={group.id} className="bg-white border border-amber-100 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                    <div className="space-y-2 min-w-0 break-words">
                        <p className="text-sm font-black text-gray-900">
                            Principal: {group.primary.name}
                            <span className="ml-2 text-xs font-bold text-gray-500">
                                {group.primary.email || group.primary.phone || group.primary.address || 'sin datos extra'}
                            </span>
                        </p>
                        <div className="space-y-1">
                            {group.duplicates.map((duplicate) => (
                                <p key={duplicate.id} className="text-xs text-gray-600">
                                    Duplicado: {duplicate.name} · {duplicate.email || duplicate.phone || duplicate.address || 'sin referencia'}
                                    {' · '}
                                    Coincide por: {(group.reasonsByClientId[duplicate.id] || []).map(formatDuplicateReasonLabel).join(', ')}
                                </p>
                            ))}
                        </div>
                    </div>
                    {canMerge ? (
                        <button
                            onClick={() => onMerge(group.id)}
                            disabled={mergingGroupId === group.id}
                            className="bg-amber-500 text-white px-4 py-3 rounded-2xl font-bold hover:bg-amber-600 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {mergingGroupId === group.id ? 'Fusionando...' : 'Fusionar Grupo'}
                        </button>
                    ) : (
                        <div className="rounded-2xl bg-amber-100 px-4 py-3 text-sm font-bold text-amber-900">
                            Solo admin, jefe, facturador o tesorero pueden fusionar
                        </div>
                    )}
                </div>
            ))}
        </div>
    </div>
);

export default DuplicateGroupsPanel;
