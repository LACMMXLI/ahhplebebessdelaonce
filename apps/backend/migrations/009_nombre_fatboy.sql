-- El negocio cambia de nombre a "Fatboy · El Rey del Sabor" (nuevo logo).
UPDATE ajustes SET valor = 'Fatboy' WHERE clave = 'nombre';
-- El eslogan solo se cambia si seguía el anterior; si el dueño escribió otro, se respeta.
UPDATE ajustes SET valor = 'El Rey del Sabor'
 WHERE clave = 'slogan' AND valor IN ('Donde el antojo se vuelve arte', 'Andamos al cien mi gente bonita. Hay que pasárnosla bien.');
