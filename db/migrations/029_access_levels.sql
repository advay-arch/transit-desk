-- Access Control Levels: "Add" is now separate from "Edit", and the route permission is gone.
-- Anyone whose Edit was changed by the Administrator keeps the same answer for Add.
insert into role_abilities (org_id, role, ability, allowed, set_by, set_at)
  select org_id, role, replace(ability, '.write', '.add'), allowed, set_by, set_at from role_abilities
   where ability in ('client.write', 'vendor.write', 'place.write', 'vehicle.write', 'driver.write', 'petrol_pump.write', 'rate.write')
  on conflict do nothing;
insert into employee_abilities (org_id, employee_id, ability, allowed, reason, set_by, set_at)
  select org_id, employee_id, replace(ability, '.write', '.add'), allowed, reason, set_by, set_at from employee_abilities
   where ability in ('client.write', 'vendor.write', 'place.write', 'vehicle.write', 'driver.write', 'petrol_pump.write', 'rate.write')
  on conflict do nothing;
delete from role_abilities where ability = 'route.write';
delete from employee_abilities where ability = 'route.write';
