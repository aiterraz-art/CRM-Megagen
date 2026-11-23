-- Bodega debe poder ajustar stock. El boton "Ajustar stock" y apply_inventory_manual_adjustment
-- exigen MANAGE_INVENTORY y VIEW_INVENTORY_ANALYTICS; bodega solo tenia el primero.
INSERT INTO public.role_permissions (role, permission)
SELECT 'bodega', 'VIEW_INVENTORY_ANALYTICS'
WHERE NOT EXISTS (
    SELECT 1
    FROM public.role_permissions
    WHERE role = 'bodega'
      AND permission = 'VIEW_INVENTORY_ANALYTICS'
);
